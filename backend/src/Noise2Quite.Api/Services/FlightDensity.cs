using System.IO.Compression;
using System.Runtime.InteropServices;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Squares of the map around an airport, and how many flights passed near each. They are squares of the Mercator
/// projection, that of the map, counted from the same origin everywhere: those of two airports fall on each other.
/// </summary>
/// <param name="X">First column, like <paramref name="Y"/> the first row, the one in the south.</param>
public sealed record DensityGrid(int X, int Y, int Width, int Height, double Lat, double ElevationM)
{
    /// <summary>Side of a square in metres of the projection: about 250 m on the ground in Belgium.</summary>
    public const double CellM = 400;
    /// <summary>A flight counts for a square when it passes this close to its centre, seen from above.</summary>
    public const double WithinM = 500;
    /// <summary>Above the airport. Higher, flights are recorded only when they go there or come from there.</summary>
    public const double BelowFt = 10_000;
    private const int Version = 1;
    private const double Earth = 6_378_137;

    public int Size => Width * Height;
    /// <summary>Another one means that the squares or the rule changed.</summary>
    public string Key => $"{Version}:{X}:{Y}:{Width}:{Height}";

    public static DensityGrid Around(ActiveAirport airport, double radiusKm)
    {
        var reach = radiusKm * 1000 / Math.Cos(airport.Lat * Math.PI / 180);
        var (x, y) = Project(airport.Lat, airport.Lon);
        int x0 = (int)Math.Floor((x - reach) / CellM), y0 = (int)Math.Floor((y - reach) / CellM);
        return new DensityGrid(x0, y0, (int)Math.Ceiling((x + reach) / CellM) - x0, (int)Math.Ceiling((y + reach) / CellM) - y0, airport.Lat, airport.ElevationM);
    }

    public static (double X, double Y) Project(double lat, double lon)
        => (Earth * lon * Math.PI / 180, Earth * Math.Log(Math.Tan(Math.PI / 4 + lat * Math.PI / 360)));

    /// <summary>Each flight counts once in a square, and once in the night when it passed there between 23:00 and 07:00.</summary>
    /// <returns>The squares of the whole day, then those of the night.</returns>
    public ushort[] Count(IEnumerable<PastFlight> flights, DateTime from, DateTime to, TimeZoneInfo zone)
    {
        var counts = new ushort[2 * Size];
        var last   = new int[2 * Size];   // the flight that was counted there last
        var reach  = WithinM / Math.Cos(Lat * Math.PI / 180) / CellM;
        var top    = ElevationM + BelowFt * 0.3048;
        var number = 0;
        foreach (var flight in flights)
        {
            number++;
            var points = flight.Points;
            for (var i = 0; i + 1 < points.Count; i++)
            {
                var (a, b) = (points[i], points[i + 1]);
                if (a.TimestampUtc < from || a.TimestampUtc >= to || a.OnGround || b.OnGround || a.AltM is not { } height || height > top) continue;
                if ((b.TimestampUtc - a.TimestampUtc).TotalSeconds > PastTrafficService.MaxGapSeconds) continue;
                var night = TimeZoneInfo.ConvertTimeFromUtc(a.TimestampUtc, zone).Hour is >= 23 or < 7;
                Mark(a, b, reach, number, night, counts, last);
            }
        }
        return counts;
    }

    private void Mark(TrajectoryPoint a, TrajectoryPoint b, double reach, int number, bool night, ushort[] counts, int[] last)
    {
        var ((ax, ay), (bx, by)) = (Square(a), Square(b));
        double dx = bx - ax, dy = by - ay, length2 = dx * dx + dy * dy;
        int left = Math.Max(0, (int)Math.Ceiling(Math.Min(ax, bx) - reach)), right = Math.Min(Width - 1, (int)Math.Floor(Math.Max(ax, bx) + reach));
        int low  = Math.Max(0, (int)Math.Ceiling(Math.Min(ay, by) - reach)), high  = Math.Min(Height - 1, (int)Math.Floor(Math.Max(ay, by) + reach));
        for (var y = low; y <= high; y++)
            for (var x = left; x <= right; x++)
            {
                var t = length2 > 0 ? Math.Clamp(((x - ax) * dx + (y - ay) * dy) / length2, 0, 1) : 0;
                double ex = ax + dx * t - x, ey = ay + dy * t - y;
                if (ex * ex + ey * ey > reach * reach) continue;
                Add(y * Width + x);
                if (night) Add(Size + y * Width + x);
            }

        void Add(int at)
        {
            if (last[at] == number) return;
            last[at] = number;
            if (counts[at] < ushort.MaxValue) counts[at]++;
        }
    }

    /// <summary>In squares from the centre of the first one.</summary>
    private (double X, double Y) Square(TrajectoryPoint p)
    {
        var (x, y) = Project(p.Lat, p.Lon);
        return (x / CellM - X - 0.5, y / CellM - Y - 0.5);
    }

    public static byte[] Pack(ushort[] counts)
    {
        using var packed = new MemoryStream();
        using (var zip = new GZipStream(packed, CompressionLevel.Optimal)) zip.Write(MemoryMarshal.AsBytes(counts.AsSpan()));
        return packed.ToArray();
    }

    public static ushort[] Unpack(byte[] packed, int size)
    {
        var counts = new ushort[size];
        using var zip = new GZipStream(new MemoryStream(packed), CompressionMode.Decompress);
        zip.ReadExactly(MemoryMarshal.AsBytes(counts.AsSpan()));
        return counts;
    }
}

/// <summary>Flights added up over several days. Divide by <paramref name="Days"/> for a usual day.</summary>
/// <param name="KnownKm">Further from the airport, some flights are not recorded.</param>
/// <param name="Cells">Gzip of 16-bit numbers, the lowest byte first: each row from west to east, from the south; the whole day, then the night.</param>
public sealed record FlightDensity(string Airport, double Lat, double Lon, int Days, string From, string To, int X, int Y, int Width, int Height, double CellM,
    double WithinM, double BelowFt, double KnownKm, byte[] Cells);

/// <summary>Keeps the squares of each past day, and adds them up.</summary>
public sealed class FlightDensityService(AppDbContext db, TrackHistoryService history, PastTrafficService traffic, TrafficKindService kinds, Airports airports, IMemoryCache cache)
{
    public static readonly int[] Periods = [1, 7, 30];
    /// <summary>A day with less traffic data than this would look quiet.</summary>
    private const double EnoughRecorded = 0.9;
    /// <summary>Days counted at each look: the first look of an airport must not hold the small server.</summary>
    private const int AtOnce = 5;
    private static readonly TrackArea Area = new();

    private static string Id(DateOnly date) => $"{date:yyyy-MM-dd}";

    /// <summary>Counts the past days that are saved and not counted yet, the latest first.</summary>
    public async Task<int> CatchUpAsync(CancellationToken ct)
    {
        var airport = airports.Current;
        var (grid, today) = (DensityGrid.Around(airport, Area.TrackRadiusKm), TrackHistoryService.DateAt(airport, history.Now));
        var oldest = Id(today.AddDays(-Periods[^1]));
        await db.DensityDays.Where(d => d.Airport == airport.Icao && string.Compare(d.Date, oldest) < 0).ExecuteDeleteAsync(ct);
        var kept = (await db.DensityDays.Where(d => d.Airport == airport.Icao && d.Grid == grid.Key).Select(d => d.Date).ToListAsync(ct)).ToHashSet();
        var made = 0;
        for (var date = today.AddDays(-1); date >= today.AddDays(-Periods[^1]) && made < AtOnce; date = date.AddDays(-1))
        {
            if (kept.Contains(Id(date)) || !await history.IsSavedAsync(airport, date, ct)) continue;
            var (from, to) = TrackHistoryService.PeriodOf(airport, date);
            // The estimated ends of a flight go beyond its record.
            var period  = await history.ReadAsync(airport, from - 240, to + 240, ct);
            var flights = period.Tracks.Where(t => kinds.IsAircraft(t.Icao24, onGround: false)).Select(t => traffic.Of(t, period.Weather));
            var counts  = grid.Count(flights, Time(from), Time(to), TrackHistoryService.Zone(airport));
            var unknown = period.Gaps.Sum(g => Math.Max(0, Math.Min(g.ToUtc, to) - Math.Max(g.FromUtc, from)));

            var row = await db.DensityDays.FirstOrDefaultAsync(d => d.Airport == airport.Icao && d.Date == Id(date), ct)
                ?? db.DensityDays.Add(new DensityDay { Airport = airport.Icao, Date = Id(date) }).Entity;
            (row.Grid, row.Recorded, row.Cells) = (grid.Key, 1 - unknown / (double)(to - from), DensityGrid.Pack(counts));
            await db.SaveChangesAsync(ct);
            db.ChangeTracker.Clear();
            made++;
        }
        return made;
    }

    /// <summary>The last days counted, added up. Null when there is none.</summary>
    public async Task<FlightDensity?> OfAsync(int days, CancellationToken ct)
    {
        var airport = airports.Current;
        var grid    = DensityGrid.Around(airport, Area.TrackRadiusKm);
        var rows    = db.DensityDays.AsNoTracking().Where(d => d.Airport == airport.Icao && d.Grid == grid.Key && d.Recorded >= EnoughRecorded);
        var dates   = await rows.OrderByDescending(d => d.Date).Select(d => d.Date).Take(days).ToListAsync(ct);
        if (dates.Count == 0) return null;
        return await cache.GetOrCreateAsync(("density", airport.Icao, days, grid.Key, dates[0], dates[^1], dates.Count), async entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromHours(6);
            var sum = new ushort[2 * grid.Size];
            foreach (var date in dates)
            {
                var day = DensityGrid.Unpack(await rows.Where(d => d.Date == date).Select(d => d.Cells).FirstAsync(ct), sum.Length);
                for (var i = 0; i < sum.Length; i++) sum[i] = (ushort)Math.Min(ushort.MaxValue, sum[i] + day[i]);
            }
            return new FlightDensity(airport.Icao, airport.Lat, airport.Lon, dates.Count, dates[^1], dates[0], grid.X, grid.Y, grid.Width, grid.Height, DensityGrid.CellM,
                DensityGrid.WithinM, DensityGrid.BelowFt, Area.RadiusKm, DensityGrid.Pack(sum));
        });
    }

    private static DateTime Time(long utc) => DateTimeOffset.FromUnixTimeSeconds(utc).UtcDateTime;
}

/// <summary>Every quarter of an hour, looks for past days that are saved and not counted yet.</summary>
public sealed class FlightDensityDailyService(IServiceScopeFactory scopes, Airports airports, IOptions<TrackHistoryOptions> options, ILogger<FlightDensityDailyService> log) : BackgroundService
{
    private static readonly TimeSpan Every = TimeSpan.FromMinutes(15);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!options.Value.Enabled) return;
        await Task.Delay(TimeSpan.FromMinutes(3), stoppingToken);   // the site starts first
        using var timer = new PeriodicTimer(Every);
        do
        {
            // One airport that fails must not stop the others.
            foreach (var airport in airports.Open)
                try
                {
                    using var here = airports.Use(airport);
                    await using var scope = scopes.CreateAsyncScope();
                    var days = await scope.ServiceProvider.GetRequiredService<FlightDensityService>().CatchUpAsync(stoppingToken);
                    if (days > 0) log.LogInformation("[Density] {Icao}: {Count} days counted", airport.Icao, days);
                }
                catch (Exception ex) when (ex is not OperationCanceledException) { log.LogWarning(ex, "[Density] Not counted for {Icao}, next try in {Every}", airport.Icao, Every); }
        }
        while (await timer.WaitForNextTickAsync(stoppingToken));
    }
}

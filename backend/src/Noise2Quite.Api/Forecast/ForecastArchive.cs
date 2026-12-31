using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Forecast;

/// <summary>What is ready to be read, in memory.</summary>
public sealed class ForecastState
{
    public SemaphoreSlim One { get; } = new(1, 1);
    /// <summary>By airport, like the winds of tomorrow. Emptied when the settings change.</summary>
    public ConcurrentDictionary<string, (DateTimeOffset MadeAt, NoiseForecast? Value)> Latest { get; } = new();
    /// <summary>One at a time: a trial makes the forecast of each past day again.</summary>
    public SemaphoreSlim Trials { get; } = new(1, 1);
    /// <summary>Wind expected for each hour of tomorrow, as last read.</summary>
    public ConcurrentDictionary<string, HourWind?[]> Tomorrow { get; } = new();
    /// <summary>Last bulletins received: the one in force, and the one of the evening before a day.</summary>
    private readonly Dictionary<string, (Taf Taf, DateTimeOffset ReadAt)> _bulletins = [];

    /// <summary>The bulletin asked for, or the last one received when the service does not answer: its hours stay right. To call under <see cref="One"/>.</summary>
    public async Task<Taf?> BulletinAsync(string key, TimeSpan fresh, DateTimeOffset now, Func<Task<Taf?>> read)
    {
        if (_bulletins.TryGetValue(key, out var kept) && now - kept.ReadAt < fresh) return kept.Taf;
        if (await read() is not { } taf) return kept.Taf;
        foreach (var old in _bulletins.Where(b => now - b.Value.ReadAt > TimeSpan.FromDays(2)).Select(b => b.Key).ToList()) _bulletins.Remove(old);
        _bulletins[key] = (taf, now);
        return taf;
    }
    /// <summary>Past days whose weather bulletin was asked for and not found.</summary>
    public HashSet<string> WithoutBulletin { get; } = [];
    /// <summary>When to look again at a day that lacked a station.</summary>
    public Dictionary<string, DateTimeOffset> ReadAgain { get; } = [];
}

/// <param name="Hour">First of the three, at the airport.</param>
/// <param name="WindFromDeg">Null with <paramref name="WindKt"/>: not forecast yet.</param>
/// <param name="Runway">Direction expected, "24". Null when both are possible.</param>
public sealed record ForecastBlock(int Hour, int? WindFromDeg, int? WindKt, string? Runway);
/// <param name="Kind">"departures" or "arrivals" when they are most of what is expected; null when it is mixed or not sure.</param>
/// <param name="Heard">What was counted afterwards. Null: not yet, or not known.</param>
/// <param name="Takeoffs">Expected among <paramref name="Passes"/>, like <paramref name="Landings"/>. What is left is something else.</param>
public sealed record ForecastCell(int? Passes, int? Takeoffs, int? Landings, string? Level, string? Kind, int? Heard, string? HeardLevel);
/// <param name="Rebuilt">Computed afterwards, with the weather bulletin of the evening before.</param>
public sealed record ForecastDayAnswer(string Date, bool Rebuilt, int BlockHours, IReadOnlyList<ForecastBlock> Blocks, IReadOnlyDictionary<string, IReadOnlyList<ForecastCell>> Stations);
public sealed record ForecastStation(string Id, string Name, double Lat, double Lon);
/// <param name="FromHour">First hour counted.</param>
/// <param name="Checks">Blocks from <paramref name="FromHour"/> to midnight, all stations together. Those of the night are left out: always calm, they would flatter the result.</param>
/// <param name="Right">Share with the right level, 0 to 1.</param>
/// <param name="Opposite">Share where it said calm and was busy, or the contrary.</param>
public sealed record ForecastScore(int Days, int Checks, double Right, double Opposite, int FromHour);
/// <param name="Days">Today and tomorrow.</param>
/// <param name="Past">What was forecast before each day began, beside what was heard; the latest first.</param>
public sealed record NoiseForecast(string Airport, string Timezone, long MadeUtc, long? BulletinUtc, int BlockHours, int CalmBelow, int BusyFrom, int LearnedDays, RunwayPlace Runway,
    IReadOnlyList<ForecastStation> Stations, IReadOnlyList<ForecastDayAnswer> Days, IReadOnlyList<ForecastDayAnswer> Past, ForecastScore? Score);

/// <summary>The main runway, to draw it. <paramref name="Name"/> is used towards <paramref name="Bearing"/>.</summary>
public sealed record RunwayPlace(string Name, string Other, double Bearing, double Lat, double Lon);

/// <summary>Keeps what the forecast needs of each past day, and what was forecast for it.</summary>
public sealed partial class ForecastArchive(AppDbContext db, TrackHistoryService history, PastNoiseService noise, PointsDataService points,
    Airports airports, AirportGround grounds, TafClient tafs, SettingStore settings, ForecastState state, ILogger<ForecastArchive> log)
{
    /// <summary>The tracks and the noise of older days are no longer there.</summary>
    public const int ReadDays = 30, KeepDays = 400;
    /// <summary>The agent can finish the noise of a day later: during these days, a day that lacks a station is read again.</summary>
    private const int WaitDays = 3;
    private static readonly TimeSpan AgainAfter = TimeSpan.FromHours(6);

    private static string Id(DateOnly date) => $"{date:yyyy-MM-dd}";

    private List<VirtualNoisePoint> Stations() => points.VisibleTo(null).Where(p => p.Enabled).OrderBy(p => p.Id, StringComparer.Ordinal).ToList();

    /// <summary>The main runway: the longest one.</summary>
    public Runway? MainRunway() => grounds.Of(airports.Current.Icao)?.Runways.MaxBy(r => r.Length);

    /// <summary>Reads the past days that are saved and not read yet, one at a time.</summary>
    /// <returns>Days read.</returns>
    public async Task<int> CatchUpAsync(CancellationToken ct)
    {
        var airport = airports.Current;
        if (MainRunway() is not { } runway) return 0;
        var today    = TrackHistoryService.DateAt(airport, history.Now);
        var stations = Stations();
        var mark     = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(string.Join('\n', stations.Select(p => points.SeriesOf(airport.Icao, p))))))[..12];
        var first    = Id(today.AddDays(-ReadDays));
        var kept     = await db.ForecastDays.Where(d => d.Airport == airport.Icao && string.Compare(d.Date, first) >= 0 && d.Observed != null && d.Stations == mark)
            .Select(d => d.Date).ToListAsync(ct);
        var read = 0;
        for (var date = today.AddDays(-1); date >= today.AddDays(-ReadDays); date = date.AddDays(-1))
        {
            if (kept.Contains(Id(date)) || state.ReadAgain.TryGetValue(airport.Icao + Id(date) + mark, out var next) && history.Now < next || !await history.IsSavedAsync(airport, date, ct)) continue;
            var heard = new List<(string, StationNoise)>();
            foreach (var p in stations)
                if (await noise.SavedDayAsync(airport, p, date, ct) is { } day) heard.Add((points.SeriesOf(airport.Icao, p), day));
            if (heard.Count == 0) continue;
            // A station can also be new, without any past: the others do not wait for it.
            var whole = heard.Count == stations.Count || date <= today.AddDays(-WaitDays);
            if (!whole) state.ReadAgain[airport.Icao + Id(date) + mark] = history.Now + AgainAfter;

            var (from, to) = TrackHistoryService.PeriodOf(airport, date);
            var traffic = DayTraffic.Of(airport, date, await history.ReadAsync(airport, from, to, ct), runway, heard);
            var row = await RowAsync(airport.Icao, date, ct);
            (row.Observed, row.Stations) = (JsonSerializer.Serialize(traffic), whole ? mark : "");
            await db.SaveChangesAsync(ct);
            read++;
        }
        var oldest = Id(today.AddDays(-KeepDays));
        await db.ForecastDays.Where(d => d.Airport == airport.Icao && string.Compare(d.Date, oldest) < 0).ExecuteDeleteAsync(ct);
        if (read > 0) log.LogInformation("[Forecast] {Count} past days read", read);
        return read;
    }

    // ── Forecast ──────────────────────────────────────────────────────────────

    private static readonly TimeSpan Fresh = TimeSpan.FromMinutes(20);

    /// <summary>The forecast of today and tomorrow. Null without a week of past. Made again when it is old.</summary>
    public async Task<NoiseForecast?> LatestAsync(bool again, CancellationToken ct)
    {
        await state.One.WaitAsync(ct);
        try
        {
            var icao = airports.Current.Icao;
            if (!again && state.Latest.TryGetValue(icao, out var l) && history.Now - l.MadeAt < Fresh) return l.Value;
            var value = await MakeAsync(ct);
            state.Latest[icao] = (history.Now, value);
            return value;
        }
        finally { state.One.Release(); }
    }

    /// <summary>The bulletin of 17:00 UTC covers the whole next day.</summary>
    private static DateTimeOffset EveningBefore(DateOnly date) => new(date.AddDays(-1).ToDateTime(new TimeOnly(18, 0)), TimeSpan.Zero);

    private async Task<NoiseForecast?> MakeAsync(CancellationToken ct)
    {
        var airport = airports.Current;
        if (MainRunway() is not { } runway) return null;
        var rules    = await settings.GetAsync<ForecastSettings>(ct);
        var stations = Stations();
        var series   = stations.ToDictionary(p => p.Id, p => points.SeriesOf(airport.Icao, p));
        var today    = TrackHistoryService.DateAt(airport, history.Now);
        var now      = history.Now.ToUnixTimeSeconds();
        var first    = Id(today.AddDays(-ReadDays - rules.LearnDays));
        var rows     = await db.ForecastDays.Where(d => d.Airport == airport.Icao && string.Compare(d.Date, first) >= 0).OrderBy(d => d.Date).ToListAsync(ct);
        var past     = rows.Where(r => r.Observed is not null).Select(r => (Date: DateOnly.ParseExact(r.Date, "yyyy-MM-dd"), Traffic: JsonSerializer.Deserialize<DayTraffic>(r.Observed!)!))
            .Where(d => d.Date < today).ToList();

        HourWind?[] WindsOf(DateOnly date, params Taf?[] bulletins)
        {
            var zone = TrackHistoryService.Zone(airport);
            HourWind? WindAt(int hour)
            {
                // The middle of the hour; on the day when the clocks change, an hour is missing or double: near enough.
                var utc = new DateTimeOffset(date.ToDateTime(new TimeOnly(hour, 30)), zone.GetUtcOffset(date.ToDateTime(new TimeOnly(hour, 30)))).ToUnixTimeSeconds();
                return bulletins.Select(b => b?.WindAt(utc)).FirstOrDefault(w => w is not null);
            }
            return Enumerable.Range(0, 24).Select(WindAt).ToArray();
        }
        DayForecast? Make(DateOnly date, bool rebuilt, HourWind?[] winds, long? issuedUtc) => Forecaster.Make(date, past, series, runway.Bearing, h => winds[h], now, issuedUtc, rebuilt, rules);
        static long? Issued(params Taf?[] bulletins) => bulletins.OfType<Taf>().FirstOrDefault()?.IssuedUtc.ToUnixTimeSeconds();

        // Past days without a forecast: made again as it would have been the evening before.
        // Those are also made again when the settings change. One that was told before its day never is.
        foreach (var (date, _) in past.Where(d => d.Date >= today.AddDays(-ReadDays)))
        {
            var row = rows.First(r => r.Date == Id(date));
            var key = airport.Icao + row.Date;
            var kept = row.Forecast is null ? null : JsonSerializer.Deserialize<DayForecast>(row.Forecast);
            if (kept is not null && (!kept.Rebuilt || kept.Rules == rules.Rules)) continue;
            if (past.Count(d => d.Date < date) < rules.MinDays) continue;
            var (winds, issued) = (kept?.Winds, kept?.IssuedUtc);
            if (winds is null)
            {
                if (state.WithoutBulletin.Contains(key)) continue;
                if (await tafs.GetAsync(airport.Icao, EveningBefore(date), ct) is not { } bulletin) { state.WithoutBulletin.Add(key); continue; }
                (winds, issued) = (WindsOf(date, bulletin), Issued(bulletin));
            }
            if (Make(date, true, winds, issued) is { } made) row.Forecast = JsonSerializer.Serialize(made);
        }

        // The settings can be saved several times in a minute: the bulletin does not change so fast, and that of the evening before never.
        var latest  = await state.BulletinAsync(airport.Icao, TimeSpan.FromMinutes(10), history.Now, () => tafs.GetAsync(airport.Icao, null, ct));
        var evening = await state.BulletinAsync(airport.Icao + Id(today), TimeSpan.FromDays(1), history.Now, () => tafs.GetAsync(airport.Icao, EveningBefore(today), ct));
        var tomorrow = state.Tomorrow[airport.Icao] = WindsOf(today.AddDays(1), latest);
        var (ahead, next) = (Make(today, false, WindsOf(today, latest, evening), Issued(latest, evening)), Make(today.AddDays(1), false, tomorrow, Issued(latest)));
        // Kept only once a bulletin covers the whole day, and never touched again once the day has begun.
        if (next is not null && next.Blocks.All(b => b.Wind is not null))
        {
            var row = rows.FirstOrDefault(r => r.Date == Id(today.AddDays(1))) ?? await RowAsync(airport.Icao, today.AddDays(1), ct);
            row.Forecast = JsonSerializer.Serialize(next);
        }
        await db.SaveChangesAsync(ct);
        if (ahead is null || next is null) return null;

        var done = past.Select(d => (d.Date, d.Traffic, Forecast: rows.First(r => r.Date == Id(d.Date)).Forecast is { } f ? JsonSerializer.Deserialize<DayForecast>(f) : null))
            .Where(d => d.Forecast is not null && d.Date >= today.AddDays(-ReadDays)).Select(d => Answer(d.Date, d.Forecast!, d.Traffic, series.Keys, runway, rules)).Reverse().ToList();
        var cells = done.SelectMany(d => Scored(d, rules)).ToList();
        return new NoiseForecast(airport.Icao, airport.Timezone, now, (latest ?? evening)?.IssuedUtc.ToUnixTimeSeconds(), rules.BlockHours, rules.CalmBelow, rules.BusyFrom,
            past.Count(d => d.Date >= today.AddDays(-rules.LearnDays)), PlaceOf(runway),
            stations.Where(p => ahead.Stations.ContainsKey(p.Id)).Select(p => new ForecastStation(p.Id, p.Name, p.Lat, p.Lon)).ToList(),
            [Answer(today, ahead, null, series.Keys, runway, rules), Answer(today.AddDays(1), next, null, series.Keys, runway, rules)], done.Take(rules.ShownPast).ToList(),
            cells.Count == 0 ? null : new ForecastScore(done.Count, cells.Count, (double)cells.Count(c => c.Level == c.HeardLevel) / cells.Count,
                (double)cells.Count(Opposite) / cells.Count, rules.ScoredFrom));
    }

    private RunwayPlace PlaceOf(Runway r) => new(r.Name, r.Other, r.Bearing, airports.Current.Lat, airports.Current.Lon);

    private static bool Opposite(ForecastCell c) => c.Level != c.HeardLevel && c.Level != nameof(Busy.Medium) && c.HeardLevel != nameof(Busy.Medium);
    /// <summary>The blocks that count in the score.</summary>
    private static IEnumerable<ForecastCell> Scored(ForecastDayAnswer d, ForecastSettings rules)
        => d.Stations.Values.SelectMany(c => c.Where((_, i) => i * d.BlockHours >= rules.ScoredFrom)).Where(c => c.Level is not null && c.HeardLevel is not null);

    private static ForecastDayAnswer Answer(DateOnly date, DayForecast f, DayTraffic? heard, IReadOnlyCollection<string> stations, Runway runway, ForecastSettings rules) => new(Id(date), f.Rebuilt, f.BlockHours,
            f.Blocks.Select((b, i) => new ForecastBlock(i * f.BlockHours,
                b.Wind is null ? null : (int)Math.Round(Math.Atan2(b.Wind.East, b.Wind.North) * 18 / Math.PI + 36) % 36 * 10, b.Wind is null ? null : (int)Math.Round(Math.Sqrt(b.Wind.East * b.Wind.East + b.Wind.North * b.Wind.North)),
                b.Wind is null ? null : b.First >= rules.Sure ? runway.Name : b.First <= 1 - rules.Sure ? runway.Other : null)).ToList(),
            f.Stations.Where(s => stations.Contains(s.Key)).ToDictionary(s => s.Key, s => (IReadOnlyList<ForecastCell>)s.Value.Select((c, i) =>
            {
                var counted = heard is not null && heard.Stations.TryGetValue(s.Key, out var there) ? Forecaster.Heard(heard, there, f.BlockHours)[i] : null;
                return new ForecastCell(c?.Passes, c is null ? null : (int)Math.Round(c.Departures), c is null ? null : (int)Math.Round(c.Arrivals), c is null ? null : rules.LevelOf(c.Passes, f.BlockHours).ToString(), KindOf(c, f.Blocks[i], rules.Sure), counted, counted is { } n ? rules.LevelOf(n, f.BlockHours).ToString() : null);
            }).ToList()));

    private static string? KindOf(BlockNoise? c, BlockWind block, double sure)
        => c is null || block.Wind is null || c.Arrivals + c.Departures < 1 ? null
         : c.Departures >= sure * (c.Arrivals + c.Departures) ? "departures" : c.Arrivals >= sure * (c.Arrivals + c.Departures) ? "arrivals" : null;

    private async Task<ForecastDay> RowAsync(string icao, DateOnly date, CancellationToken ct)
    {
        var row = await db.ForecastDays.FirstOrDefaultAsync(d => d.Airport == icao && d.Date == Id(date), ct);
        if (row is null) db.ForecastDays.Add(row = new ForecastDay { Airport = icao, Date = Id(date) });
        return row;
    }
}

/// <summary>Every quarter of an hour: reads the past days that arrived, and makes the forecast with the last weather bulletin.</summary>
public sealed class ForecastDailyService(IServiceScopeFactory scopes, Airports airports, IOptions<TrackHistoryOptions> options, ILogger<ForecastDailyService> log) : BackgroundService
{
    private static readonly TimeSpan Every = TimeSpan.FromMinutes(15);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!options.Value.Enabled) return;
        await Task.Delay(TimeSpan.FromMinutes(2), stoppingToken);   // the site starts first
        using var timer = new PeriodicTimer(Every);
        do
        {
            // One airport that fails must not stop the others.
            foreach (var airport in airports.Open)
                try
                {
                    using var here = airports.Use(airport);
                    await using var scope = scopes.CreateAsyncScope();
                    var archive = scope.ServiceProvider.GetRequiredService<ForecastArchive>();
                    await archive.CatchUpAsync(stoppingToken);
                    await archive.LatestAsync(again: true, stoppingToken);
                }
                catch (Exception ex) when (ex is not OperationCanceledException) { log.LogWarning(ex, "[Forecast] Not made for {Icao}, next try in {Every}", airport.Icao, Every); }
        }
        while (await timer.WaitForNextTickAsync(stoppingToken));
    }
}

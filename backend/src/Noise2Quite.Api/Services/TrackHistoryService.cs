using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>Bound from "TrackHistory". The past days are saved by Noise2Quite.TrackAgent.</summary>
public sealed class TrackHistoryOptions
{
    public const string Section = "TrackHistory";

    /// <summary>Cosmos DB account, read with the identity of the application. Empty: no history.</summary>
    public string  CosmosEndpoint { get; init; } = "";
    public string  Database       { get; init; } = "noise2quite";
    public string  Container      { get; init; } = "tracks";
    /// <summary>Tenant of the account, when it is not the usual one of the signed-in developer.</summary>
    public string? TenantId       { get; init; }
    /// <summary>Folder of days saved by "TrackAgent record", instead of Cosmos DB.</summary>
    public string  Folder         { get; init; } = "";
    /// <summary>Folder of noise days saved by "TrackAgent noise", instead of those beside the tracks.</summary>
    public string  NoiseFolder    { get; init; } = "";

    /// <summary>How many days back a visitor can go: 1 is yesterday. One more until yesterday is saved, in the morning.</summary>
    public int GuestDays  { get; init; } = 1;

    public bool Enabled => CosmosEndpoint.Length > 0 || Folder.Length > 0;
}

/// <param name="Date">Day at the airport, not UTC.</param>
/// <param name="Tracks">Passages that started that day.</param>
/// <param name="Recorded">Share of the day with traffic data, 0 to 1.</param>
/// <param name="Missing">Aircraft without a track, in the UTC day of the same date.</param>
/// <param name="Rebuilt">Passages rebuilt in that UTC day. Null: saved before the agent did it.</param>
public sealed record HistoryDay(DateOnly Date, long FromUtc, long ToUtc, int Tracks, double Recorded, IReadOnlyList<HistoryGap> Gaps, int Missing, int? Rebuilt);

/// <summary>A period without data, which is not a period without aircraft.</summary>
public sealed record HistoryGap(long FromUtc, long ToUtc);

public sealed record HistoryPeriod(IReadOnlyList<FlightTrack> Tracks, IReadOnlyList<HistoryGap> Gaps, IReadOnlyList<WeatherReport> Weather);

/// <summary>Reads the past days. They are saved by UTC day and asked by day at the airport.</summary>
public sealed class TrackHistoryService(ITrackReader reader, IOptions<TrackHistoryOptions> options, TimeProvider? time = null) : IDisposable
{
    /// <summary>One snapshot every 10 s is usual. An hour with less than half of them is a gap.</summary>
    private const int EnoughSnapshots = 180;
    private const int Hour = 3600, Day = 24 * Hour;

    private readonly MemoryCache _days      = new(new MemoryCacheOptions { SizeLimit = 8 });   // about 1 MB each
    private readonly MemoryCache _summaries = new(new MemoryCacheOptions { SizeLimit = 400 });

    /// <summary>The oldest day that an account can see: that of <see cref="KeptDays"/>.</summary>
    public DateOnly FirstKept(ActiveAirport airport) => KeptDays.First(Today(airport));
    /// <summary>The same in days back.</summary>
    public int MemberDays(ActiveAirport airport) => KeptDays.Back(Today(airport));

    /// <summary>
    /// How many days back this person can go. Yesterday is saved at about 05:30: until then, a
    /// visitor also has the day before, otherwise there would be nothing to see during the night.
    /// </summary>
    public async Task<int> DaysBackAsync(ActiveAirport airport, bool signedIn, CancellationToken ct)
    {
        if (signedIn) return MemberDays(airport);
        var days = options.Value.GuestDays;
        return days > 0 && await SummaryAsync(airport.Icao, Today(airport).AddDays(-1), ct) is null ? days + 1 : days;
    }

    /// <summary>The oldest moment this person can ask: midnight at the airport.</summary>
    public async Task<long> EarliestUtcAsync(ActiveAirport airport, bool signedIn, CancellationToken ct)
        => Midnight(airport, Today(airport).AddDays(-await DaysBackAsync(airport, signedIn, ct)));

    /// <summary>The days this person can see, the last one first.</summary>
    public async Task<IReadOnlyList<HistoryDay>> DaysAsync(ActiveAirport airport, bool signedIn, CancellationToken ct)
    {
        var today = Today(airport);
        var days  = Enumerable.Range(1, await DaysBackAsync(airport, signedIn, ct)).Select(back => today.AddDays(-back))
            .Select(d => (Date: d, From: Midnight(airport, d), To: Midnight(airport, d.AddDays(1)))).ToList();
        if (days.Count == 0) return [];

        var utcDays = UtcDays(days[^1].From, days[0].To).ToList();
        var known   = (await Task.WhenAll(utcDays.Select(d => SummaryAsync(airport.Icao, d, ct)))).OfType<TrackDaySummary>().ToDictionary(s => s.Day);
        return days.Select(d =>
        {
            var gaps = Gaps(d.From, d.To, known);
            return new HistoryDay(d.Date, d.From, d.To,
                UtcDays(d.From, d.To).Sum(u => known.TryGetValue(u, out var s) ? s.Starts.Count(t => t >= d.From && t < d.To) : 0),
                Math.Round(1 - gaps.Sum(g => g.ToUtc - g.FromUtc) / (double)(d.To - d.From), 3), gaps,
                known.GetValueOrDefault(d.Date)?.Missing ?? 0, known.GetValueOrDefault(d.Date)?.Rebuilt);
        }).ToList();
    }

    /// <summary>Every passage with a part in the period, whole.</summary>
    public async Task<HistoryPeriod> ReadAsync(ActiveAirport airport, long fromUtc, long toUtc, CancellationToken ct)
    {
        // A flight in the air at midnight UTC is saved in two halves: the other one may be just outside the period.
        const long join = (long)PassageFinder.MaxGapSeconds + 1;
        var days   = (await Task.WhenAll(UtcDays(fromUtc - join, toUtc + join).Select(d => DayAsync(airport.Icao, d, ct)))).OfType<TrackDay>().ToList();
        var tracks = new List<FlightTrack>();
        foreach (var day in days)
        {
            var midnight = Unix(day.Day);
            foreach (var track in day.Tracks)
            {
                var before = track.StartUtc - midnight > PassageFinder.MaxGapSeconds ? -1 : tracks.FindIndex(t =>
                    t.Icao24 == track.Icao24 && t.StartUtc < midnight && t.EndUtc >= midnight - PassageFinder.MaxGapSeconds
                    && t.EndUtc <= midnight + 1 && track.StartUtc - t.EndUtc <= PassageFinder.MaxGapSeconds);
                if (before < 0) tracks.Add(track);
                else tracks[before] = tracks[before].JoinedWith(track);
            }
        }
        return new HistoryPeriod(
            tracks.Where(t => t.EndUtc > fromUtc && t.StartUtc < toUtc).OrderBy(t => t.StartUtc).ToList(),
            Gaps(fromUtc, toUtc, days.ToDictionary(d => d.Day, d => new TrackDaySummary(d.Day, [], d.Snapshots, d.Weather))),
            // One report before the period, for the weather at its start
            days.SelectMany(d => d.Weather).Where(w => Unix(w.Utc) > fromUtc - Hour && Unix(w.Utc) < toUtc).OrderBy(w => w.Utc).ToList());
    }

    private static List<HistoryGap> Gaps(long from, long to, IReadOnlyDictionary<DateOnly, TrackDaySummary> days)
    {
        var gaps = new List<HistoryGap>();
        for (var hour = from - from % Hour; hour < to; hour += Hour)
        {
            var start = DateTimeOffset.FromUnixTimeSeconds(hour).UtcDateTime;
            if (days.TryGetValue(DateOnly.FromDateTime(start), out var day) && day.Snapshots[start.Hour] >= EnoughSnapshots) continue;
            var (first, last) = (Math.Max(hour, from), Math.Min(hour + Hour, to));
            if (gaps.Count > 0 && gaps[^1].ToUtc == first) gaps[^1] = gaps[^1] with { ToUtc = last };
            else gaps.Add(new HistoryGap(first, last));
        }
        return gaps;
    }

    /// <summary>Everything received during this day at the airport is saved.</summary>
    public async Task<bool> IsSavedAsync(ActiveAirport airport, DateOnly date, CancellationToken ct) => (await UnsavedAsync(airport, date, ct)).Count == 0;

    /// <summary>The UTC days, those of the archives, that this day at the airport still lacks.</summary>
    public async Task<IReadOnlyList<DateOnly>> UnsavedAsync(ActiveAirport airport, DateOnly date, CancellationToken ct)
    {
        var (from, to) = PeriodOf(airport, date);
        var unsaved = new List<DateOnly>();
        foreach (var day in UtcDays(from, to))
            if (await SummaryAsync(airport.Icao, day, ct) is null) unsaved.Add(day);
        return unsaved;
    }

    /// <summary>The reports saved for this period, without reading its tracks.</summary>
    public async Task<IReadOnlyList<WeatherReport>> WeatherAsync(ActiveAirport airport, long fromUtc, long toUtc, CancellationToken ct)
        => (await Task.WhenAll(UtcDays(fromUtc, toUtc).Select(d => SummaryAsync(airport.Icao, d, ct)))).OfType<TrackDaySummary>()
            .SelectMany(d => d.Weather).Where(w => Unix(w.Utc) >= fromUtc && Unix(w.Utc) < toUtc).ToList();

    /// <summary>Days were saved again.</summary>
    public void Forget() { _days.Clear(); _summaries.Clear(); }

    public DateTimeOffset Now => (time ?? TimeProvider.System).GetUtcNow();

    public static DateOnly DateAt(ActiveAirport airport, DateTimeOffset utc)
        => DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(utc, Zone(airport)).DateTime);

    /// <summary>From midnight to midnight at the airport: 23, 24 or 25 hours.</summary>
    public static (long FromUtc, long ToUtc) PeriodOf(ActiveAirport airport, DateOnly date)
        => (Midnight(airport, date), Midnight(airport, date.AddDays(1)));

    /// <summary>The night that starts this evening, from 23:00 to 07:00 at the airport: 7, 8 or 9 hours.</summary>
    public static (long FromUtc, long ToUtc) NightOf(ActiveAirport airport, DateOnly evening)
    {
        return (At(evening, 23), At(evening.AddDays(1), 7));
        long At(DateOnly day, int hour) => Unix(TimeZoneInfo.ConvertTimeToUtc(day.ToDateTime(new TimeOnly(hour, 0)), Zone(airport)));
    }

    private Task<TrackDaySummary?> SummaryAsync(string icao, DateOnly day, CancellationToken ct)
        => CachedAsync(_summaries, icao, day, () => reader.ReadSummaryAsync(icao, day, ct));

    private Task<TrackDay?> DayAsync(string icao, DateOnly day, CancellationToken ct)
        => CachedAsync(_days, icao, day, () => reader.ReadAsync(icao, day, ct));

    /// <summary>A saved day does not change. A missing one can come at any time.</summary>
    private static async Task<T?> CachedAsync<T>(MemoryCache cache, string icao, DateOnly day, Func<Task<T?>> read) where T : class
    {
        if (cache.TryGetValue((icao, day), out T? known)) return known;
        var value = await read();
        return cache.Set((icao, day), value, new MemoryCacheEntryOptions
        {
            Size = 1, AbsoluteExpirationRelativeToNow = value is null ? TimeSpan.FromMinutes(5) : TimeSpan.FromHours(6),
        });
    }

    private static IEnumerable<DateOnly> UtcDays(long from, long to)
    {
        for (var day = from - from % Day; day < to; day += Day)
            yield return DateOnly.FromDateTime(DateTimeOffset.FromUnixTimeSeconds(day).UtcDateTime);
    }

    /// <summary>UTC when the name of the zone is unknown here.</summary>
    public static TimeZoneInfo Zone(ActiveAirport airport)
        => airport.Timezone.Length > 0 && TimeZoneInfo.TryFindSystemTimeZoneById(airport.Timezone, out var zone) ? zone : TimeZoneInfo.Utc;

    private DateOnly Today(ActiveAirport airport) => DateAt(airport, Now);

    private static long Midnight(ActiveAirport airport, DateOnly day)
    {
        var (zone, local) = (Zone(airport), day.ToDateTime(TimeOnly.MinValue));
        // Where the clocks go forward at midnight (Cairo, Beirut, Santiago), the day starts at 01:00.
        return Unix(TimeZoneInfo.ConvertTimeToUtc(zone.IsInvalidTime(local) ? local.AddHours(1) : local, zone));
    }

    private static long Unix(DateOnly day) => Unix(day.ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc));
    private static long Unix(DateTime utc) => new DateTimeOffset(utc, TimeSpan.Zero).ToUnixTimeSeconds();

    public void Dispose() { _days.Dispose(); _summaries.Dispose(); }
}

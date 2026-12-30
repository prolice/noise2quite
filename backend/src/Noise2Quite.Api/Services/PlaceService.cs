using Microsoft.Extensions.Caching.Memory;
using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>How "Which aircraft was that?" looks for an answer. Changed in /admin/which-aircraft, where each value can be tried at a station.</summary>
/// <param name="DefaultMinutes">Before and after the time given, when the visitor changes nothing.</param>
/// <param name="MaxMinutes">The most that can be asked: twice that is computed.</param>
/// <param name="NearM">A flight that stays further than this is an answer only when it was heard.</param>
/// <param name="PerMinuteDb">People remember a time roughly: a minute away from it weighs as much as this many decibels.</param>
/// <param name="PassLevelDb">Loudest level from which an aircraft counts as heard.</param>
/// <param name="PassSeconds">Shortest time that it must be heard.</param>
/// <param name="MaxShown">Aircraft in the answer at most.</param>
/// <param name="PathSeconds">How much of each flight is drawn, before and after its nearest point.</param>
/// <param name="OverheadDeg">"Overhead" is seen at this angle or more above the horizon (48.5° in CAP 1498).</param>
/// <param name="OverheadMaxHeightM">And no higher than this (7,000 ft in CAP 1498).</param>
public sealed record PlaceSettings(
    int DefaultMinutes = 10, int MaxMinutes = 30, double NearM = 4000, double PerMinuteDb = 1, double PassLevelDb = NoisePassTracker.MinLmax_dB, int PassSeconds = 1,
    int MaxShown = 30, int PathSeconds = 90, double OverheadDeg = Approach.OverheadDeg, double OverheadMaxHeightM = Approach.OverheadMaxHeight_m) : IKnobs
{
    public PlaceSettings() : this(DefaultMinutes: 10) { }

    public static string Key => "which-aircraft-settings";
    public static IReadOnlyList<Knob> Knobs { get; } =
    [
        new("defaultMinutes", 1, 30, 1), new("maxMinutes", 5, 60, 5), new("nearM", 500, 15_000, 250), new("perMinuteDb", 0, 10, 0.25),
        new("passLevelDb", 35, 80, 1), new("passSeconds", 1, 60, 1), new("maxShown", 1, 100, 1), new("pathSeconds", 20, 300, 10),
        new("overheadDeg", 20, 85, 0.5), new("overheadMaxHeightM", 300, 6000, 1),
    ];

    public string? Conflict() => DefaultMinutes > MaxMinutes ? "The minutes proposed cannot be more than the most that can be asked." : null;

    /// <summary>What the levels depend on.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public StationSettings Station => StationSettings.Default with { PassLevelDb = PassLevelDb, PassSeconds = PassSeconds };

    public bool Overhead(Approach a) => a.Height_m <= OverheadMaxHeightM && a.Elevation_deg >= OverheadDeg;
}

/// <summary>The flights around a moment, with what a place heard of each. It takes a second or two; what follows from it takes none.</summary>
public sealed record PlaceEvidence(
    VirtualNoisePoint Place, double GroundM, long FromUtc, long ToUtc, IReadOnlyList<PastFlight> Flights, IReadOnlyDictionary<FlightTrack, NoisePass> Heard, IReadOnlyList<HistoryGap> Gaps);

/// <param name="Weight">What the order follows: the level, less what the time given and the loudest moment differ by. Null: not heard, the nearest first.</param>
public sealed record PlaceFound(PastFlight Flight, Approach Near, NoisePass? Heard, double? Weight);

/// <summary>Finds the aircraft around a past moment at a place, and those that went over it during a day.</summary>
public sealed class PlaceService(PastNoiseService noise, PastTrafficService traffic, TrafficKindService kinds, GroundElevationService ground, TrackHistoryService history, IMemoryCache cache)
{
    /// <summary>A pass that starts or ends just outside the period is read whole.</summary>
    private const int Around = 120;
    private static readonly TimeSpan Kept = TimeSpan.FromMinutes(10);

    public async Task<PlaceEvidence> EvidenceAsync(ActiveAirport airport, double lat, double lon, long from, long to, PlaceSettings with, CancellationToken ct)
    {
        var place = new VirtualNoisePoint("place", "place", lat, lon, Enabled: true) { GroundM = await ground.AtAsync(lat, lon, ct), Settings = with.Station };
        var (flights, passes, gaps) = await noise.PlacePassesAsync(airport, place, from - Around, (int)(to - from) + 2 * Around, ct);
        var flightOf = NoiseLinks.Finder(flights.Select(f => f.Track).ToList());
        // One aircraft that comes back is heard twice by the same flight: the loudest counts.
        var heard = passes.Select(p => (Pass: p, Flight: flightOf(p))).Where(p => p.Flight is not null)
            .GroupBy(p => p.Flight!).ToDictionary(g => g.Key, g => g.MaxBy(p => p.Pass.Lmax_dB).Pass);
        return new PlaceEvidence(place, place.GroundM ?? airport.ElevationM, from, to, flights.Where(f => kinds.IsAircraft(f.Track.Icao24, onGround: false)).ToList(), heard, gaps);
    }

    /// <summary>The heard ones first: the loudest, and the nearest to the time given. Then the nearest of the others.</summary>
    public static List<PlaceFound> Rank(PlaceEvidence e, long at, long from, long to, PlaceSettings with)
        => e.Flights.Select(f => (Flight: f, Near: Approach.Of(f, e.Place.Lat, e.Place.Lon, e.GroundM, Time(from), Time(to)), Heard: e.Heard.GetValueOrDefault(f.Track)))
            .Where(f => f.Near is not null && (f.Heard is { } h ? Unix(h.LoudestUtc) >= from && Unix(h.LoudestUtc) <= to : f.Near.Distance_m <= with.NearM))
            .Select(f => new PlaceFound(f.Flight, f.Near!, f.Heard, f.Heard is { } h ? h.Lmax_dB - Math.Abs(Unix(h.LoudestUtc) - at) / 60.0 * with.PerMinuteDb : null))
            .OrderByDescending(f => f.Heard is not null).ThenByDescending(f => f.Weight ?? -f.Near.Distance_m).Take(with.MaxShown).ToList();

    /// <summary>Where the aircraft was around its nearest point: Unix seconds, latitude, longitude, height above the place (m).</summary>
    public static IEnumerable<double[]> PathOf(PlaceEvidence e, PlaceFound f, int seconds)
        => f.Flight.Points.Where(p => !p.OnGround && p.AltM is not null && Math.Abs((p.TimestampUtc - f.Near.Utc).TotalSeconds) <= seconds)
            .Select(p => new[] { Math.Round((p.TimestampUtc - DateTime.UnixEpoch).TotalSeconds, 1), Math.Round(p.Lat, 5), Math.Round(p.Lon, 5), Math.Round(p.AltM!.Value - e.GroundM) });

    /// <summary>The nearest point to a place of each flight of a day, whatever its height.</summary>
    public async Task<(IReadOnlyList<(TrackKind Kind, Approach Near)> Flights, IReadOnlyList<HistoryGap> Gaps)> DayAsync(ActiveAirport airport, double lat, double lon, DateOnly date, CancellationToken ct)
    {
        var (from, to) = TrackHistoryService.PeriodOf(airport, date);
        var height = await ground.AtAsync(lat, lon, ct) ?? airport.ElevationM;
        // The estimated ends of a flight go beyond its record.
        var period = await history.ReadAsync(airport, from - 240, to + 240, ct);
        return (period.Tracks.Where(t => kinds.IsAircraft(t.Icao24, onGround: false))
            // Its whole track, so that a flight in the air at midnight counts once, on the day when it was the nearest.
            .Select(t => (t.Kind, Near: Approach.Of(traffic.Of(t, period.Weather), lat, lon, height, DateTime.MinValue, DateTime.MaxValue)))
            .Where(f => f.Near is { } n && Unix(n.Utc) >= from && Unix(n.Utc) < to).OrderBy(f => f.Near!.Utc).Select(f => (f.Kind, f.Near!)).ToList(),
            period.Gaps.Where(g => g.ToUtc > from && g.FromUtc < to).Select(g => new HistoryGap(Math.Max(g.FromUtc, from), Math.Min(g.ToUtc, to))).ToList());
    }

    // ── Trials: at a public station only, never at the address of somebody. So they can be kept a few minutes ──

    public Task<PlaceEvidence> TrialEvidenceAsync(ActiveAirport airport, VirtualNoisePoint station, long from, long to, PlaceSettings with, CancellationToken ct)
        => KeptAsync(("place-trial", airport.Icao, station.Lat, station.Lon, from, to, with.Station), () => EvidenceAsync(airport, station.Lat, station.Lon, from, to, with, ct));

    public Task<(IReadOnlyList<(TrackKind Kind, Approach Near)> Flights, IReadOnlyList<HistoryGap> Gaps)> TrialDayAsync(ActiveAirport airport, VirtualNoisePoint station, DateOnly date, CancellationToken ct)
        => KeptAsync(("place-trial-day", airport.Icao, station.Lat, station.Lon, date), () => DayAsync(airport, station.Lat, station.Lon, date, ct));

    private async Task<T> KeptAsync<T>(object key, Func<Task<T>> make)
        => cache.TryGetValue(key, out T? found) && found is not null ? found : cache.Set(key, await make(), Kept);

    public static long Unix(DateTime utc) => (long)Math.Floor((utc - DateTime.UnixEpoch).TotalSeconds);
    private static DateTime Time(long utc) => DateTimeOffset.FromUnixTimeSeconds(utc).UtcDateTime;
}

using System.Text.Json.Serialization;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Models;

/// <summary>One aircraft of <see cref="LiveView"/>, with its track around the display time.</summary>
public sealed record LiveAircraft(
    string             Icao24,
    string?            Callsign,
    /// <summary>Aircraft or airport vehicle, for its picture on the map.</summary>
    TrafficKind        Kind,
    /// <summary>ICAO type designator, such as B738, for its shape in 3D. Null when the registry does not know it.</summary>
    string?            Type,
    double             Lat,
    double             Lon,
    double?            Altitude,
    /// <summary>
    /// Bearing from p0 to p1 (the first point after Tdisplay, i.e. > p0.t).
    /// Falls back to the raw heading stored on p0 when p1 is unavailable.
    /// </summary>
    double?            Heading,
    /// <summary>Ground speed (m/s) along the displayed track, or null when unknown.</summary>
    double?            Velocity,
    /// <summary>Vertical rate (m/s, positive = climbing), or null when unknown.</summary>
    double?            VerticalRate,
    bool               OnGround,
    /// <summary>
    /// UTC timestamp of p0: the last position before Tdisplay, or the first one after it for an
    /// aircraft that is about to appear.
    /// </summary>
    DateTimeOffset     Timestamp,
    string             TierUsed,
    LiveTrackPoint[] Trail,
    /// <summary>UTC timestamp of p1 (first point after p0), or null if unavailable.</summary>
    DateTimeOffset?    NextPointUtc,
    /// <summary>
    /// Look-ahead points strictly after p0, ordered ascending by time.
    /// Covers the display-lag window so the frontend animation loop can
    /// interpolate smoothly within the series instead of extrapolating.
    /// Empty array when no forward data is available (e.g. aircraft just appeared).
    /// </summary>
    LiveTrackPoint[] ForwardTrail
);

/// <summary>One point of the track of a <see cref="LiveAircraft"/>.</summary>
public sealed record LiveTrackPoint(
    DateTimeOffset T,
    double         Lat,
    double         Lon,
    double?        Alt,
    /// <summary>As received; only for raw samples, otherwise they follow from the track.</summary>
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] double? Heading = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] double? Velocity = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] double? VerticalRate = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool OnGround = false
);

/// <summary>
/// Response of <c>GET /api/live</c>. Computed once per poll, the same for every visitor, and
/// valid until the next poll: tracks and noise go on to the time of the computation.
/// </summary>
public sealed record LiveView(
    /// <summary>To send back as <c>since</c>.</summary>
    long                          Version,
    DateTimeOffset                DisplayTimeUtc,
    int                           DisplayLagSeconds,
    int                           AircraftCount,
    IReadOnlyList<LiveAircraft> Aircraft,
    /// <summary>Null when there is no traffic data at all.</summary>
    NoiseTimeline?                Noise,
    /// <summary>OpenSky refuses our requests until then; null when it does not.</summary>
    DateTimeOffset?               RateLimitedUntilUtc,
    DateTimeOffset?               CacheComputedAtUtc,
    /// <summary>Server UTC now at the time of the GET call: the reference for all the other times.</summary>
    DateTimeOffset                ServerNowUtc,
    /// <summary>UTC of the newest point across all cached aircraft, or null.</summary>
    DateTimeOffset?               SmoothLatestPointUtc,
    /// <summary>Number of aircraft in Tier1 interpolated cache.</summary>
    int                           InterpCount,
    /// <summary>Number of aircraft in raw trajectory store.</summary>
    int                           RawCount,
    /// <summary>Trajectory level shared by the map and every noise figure.</summary>
    PositionTier                  Level
);

/// <summary>Noise of consecutive seconds, by point.</summary>
/// <param name="StartUtc">Time of the first element of every array; the next ones follow every second.</param>
/// <param name="Known">False for a second without traffic data: that is not silence.</param>
/// <param name="Points">Every enabled point, also those where nothing is heard.</param>
public sealed record NoiseTimeline(
    DateTime StartUtc, IReadOnlyList<bool> Known, IReadOnlyList<PointNoiseTimeline> Points)
{
    /// <summary>Same content as <paramref name="frames"/> (in time order), without what repeats every second.</summary>
    public static NoiseTimeline? From(IReadOnlyList<NoiseFrame> frames)
    {
        if (frames.Count == 0) return null;

        var start = frames[0].CapturedAtUtc;
        var known = new bool[Second(frames[^1]) + 1];
        foreach (var frame in frames) known[Second(frame)] = true;

        // All frames of one computation have the same points, in the same order.
        var points = frames[0].Items.Select((first, i) =>
        {
            var heard = frames.Where(f => f.Items[i].HasData).ToList();
            if (heard.Count == 0) return new PointNoiseTimeline(first.PointId, [], []);

            var total = new double?[known.Length];
            foreach (var frame in heard) total[Second(frame)] = Math.Round(frame.Items[i].LpTotal_dB, 1);

            var aircraft = heard
                .SelectMany(f => f.Items[i].Contributions ?? [], (f, c) => (Second: Second(f), Heard: c))
                .GroupBy(x => x.Heard.Icao24)
                .Select(g =>
                {
                    var from     = g.First().Second;
                    var level    = new double?[g.Last().Second - from + 1];
                    var distance = new int?[level.Length];
                    foreach (var (second, c) in g)
                    {
                        level[second - from]    = Math.Round(c.Lp_dB, 1);
                        distance[second - from] = (int)Math.Round(c.Distance_m);
                    }
                    return new AircraftNoiseTimeline(g.Key, g.First().Heard.Callsign, from, level, distance);
                })
                .ToList();
            return new PointNoiseTimeline(first.PointId, total, aircraft);
        }).ToList();

        return new NoiseTimeline(start, known, points);

        int Second(NoiseFrame frame) => (int)(frame.CapturedAtUtc - start).TotalSeconds;
    }
}

/// <param name="Total_dB">Null when no aircraft is heard; empty when none is during the whole timeline.</param>
public sealed record PointNoiseTimeline(
    string PointId, IReadOnlyList<double?> Total_dB, IReadOnlyList<AircraftNoiseTimeline> Aircraft);

/// <param name="First">Index in the timeline of the first element of both arrays.</param>
public sealed record AircraftNoiseTimeline(
    string Icao24, string? Callsign, int First, IReadOnlyList<double?> Lp_dB, IReadOnlyList<int?> Distance_m);

using System.Collections.Concurrent;

namespace Noise2Quite.Api.Services;

// ── Use-case enum ─────────────────────────────────────────────────────────────

/// <summary>
/// Identifies WHY a track was requested — used to differentiate the follow
/// (live animation) pipeline from the full-track (historical polyline) pipeline.
///
///   FollowLive  — TrafficService fetches the last 10-min T3/T2 track every 15 s to
///                 build the smooth animation checkpoint chain.  Entry point:
///                 GET /api/tracks/{icao24}/interpolated/smooth (window=10 min, step=4 s)
///
///   FullTrack   — MapComponent.refreshFullTrack() fetches the last 30-min T3/T2
///                 track to draw the debug overlay polyline.  Entry point:
///                 GET /api/tracks/{icao24}/interpolated/smooth (window=30 min, step=4 s)
/// </summary>
public enum TrackUseCase
{
    Unknown    = 0,
    FollowLive = 1,   // animation / live-position / popup
    FullTrack  = 2,   // debug polyline overlay / historical path
}

// ── Per-call provenance snapshot ─────────────────────────────────────────────

/// <summary>
/// Records the exact parameters and outcomes of one call to the
/// interpolation pipeline for a specific <see cref="TrackUseCase"/>.
/// Written at the HTTP endpoint level; read by the debug diagnostics endpoint.
/// </summary>
public sealed record PointsPipelineTrace(
    string        Icao24,
    TrackUseCase  UseCase,
    DateTime      CapturedAtUtc,

    // ── Entry point (where the call was made) ────────────────────────────────
    string        EntryClass,          // e.g. "TracksEndpoints"
    string        EntryMethod,         // e.g. "GetSmoothedInterpolatedTrack"
    string        HttpRoute,           // e.g. "/api/tracks/{icao24}/interpolated/smooth"

    // ── Query parameters actually used ────────────────────────────────────────
    DateTime      WindowFrom,
    DateTime      WindowTo,
    double        WindowSec,
    int           StepSeconds,

    // ── Source tier actually served ───────────────────────────────────────────
    string        TierServed,          // "SmoothedInterpolated" | "Interpolated" | "Raw"
    string        TierFallbackReason,  // empty if primary tier was available

    // ── Point counts ──────────────────────────────────────────────────────────
    int           SourceRawCount,      // raw/valid/smoothed pts available in store
    int           PointsOut,           // interpolated points returned

    // ── Interpolation metadata ────────────────────────────────────────────────
    double        InterpolationRatioOut,  // pointsOut / (windowSec / stepSeconds)
    double        GapAvgSec,
    double        GapMaxSec,

    // ── Processing time ───────────────────────────────────────────────────────
    long          DurationMs,

    // ── First/last sample timestamps ─────────────────────────────────────────
    DateTime?     FirstPointUtc,
    DateTime?     LastPointUtc,

    // ── Sample points (first 5 + last 5 for divergence display) ──────────────
    PointSample[] SampleFirst5,
    PointSample[] SampleLast5
);

/// <summary>A lightweight position sample used for divergence display.</summary>
public sealed record PointSample(
    DateTime TimestampUtc,
    double   Lat,
    double   Lon,
    double?  AltM
);

// ── Divergence result ─────────────────────────────────────────────────────────

/// <summary>
/// Computed comparison between a FollowLive trace and a FullTrack trace
/// for the same aircraft.
/// </summary>
public sealed record TracesDivergence(
    bool   SourcesDiffer,          // different tier served?
    bool   EntryPointsDiffer,      // different endpoint called?
    bool   WindowsDiffer,          // different time windows?
    double FollowWindowSec,
    double FullTrackWindowSec,
    bool   StepsDiffer,
    int    FollowStep,
    int    FullTrackStep,
    bool   DensityDiffers,
    int    FollowPointsOut,
    int    FullTrackPointsOut,

    // ── Spatial divergence (matched by nearest timestamp) ─────────────────────
    double MaxDistanceM,
    double MeanDistanceM,
    int    PointsAboveThreshold,   // default threshold 200 m
    double ThresholdM,

    // ── Worst divergence point ───────────────────────────────────────────────
    DateTime? WorstTimestampUtc,
    double?   WorstFollowLat,
    double?   WorstFollowLon,
    double?   WorstFullLat,
    double?   WorstFullLon,
    double?   WorstDeltaM,

    // ── Point samples (follow first5/last5, full first5/last5) ───────────────
    PointSample[] FollowFirst5,
    PointSample[] FollowLast5,
    PointSample[] FullFirst5,
    PointSample[] FullLast5
);

// ─────────────────────────────────────────────────────────────────────────────

/// <summary>
/// In-memory store for <see cref="PointsPipelineTrace"/> entries, keyed by
/// (icao24, useCase).  Written at track HTTP request boundaries; read by the
/// debug diagnostics endpoint.
///
/// Thread-safety: ConcurrentDictionary; each value is a volatile reference
/// to the most recent trace (no ring buffer needed — one trace per use-case
/// per aircraft is sufficient for the divergence display).
///
/// Memory bound: 2 traces × MAX_AIRCRAFT × ~2 KB = ~2 MB worst case.
/// </summary>
public sealed class PointsProvenanceService
{
    private const int MaxAircraft = 2_000;

    // Key: "icao24:usecase"  (e.g. "3c6750:FollowLive")
    private readonly ConcurrentDictionary<string, PointsPipelineTrace> _traces
        = new(StringComparer.OrdinalIgnoreCase);

    private readonly Timer _purgeTimer;
    private static readonly TimeSpan PurgeAge = TimeSpan.FromMinutes(20);

    public PointsProvenanceService()
    {
        _purgeTimer = new Timer(_ => Purge(), null,
            TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(5));
    }

    // ── Public API ────────────────────────────────────────────────────────────

    /// <summary>
    /// Records (or replaces) the latest pipeline trace for
    /// (<paramref name="icao24"/>, <paramref name="useCase"/>).
    /// </summary>
    public void Record(PointsPipelineTrace trace)
    {
        var key = MakeKey(trace.Icao24, trace.UseCase);
        _traces[key] = trace;
    }

    /// <summary>
    /// Returns the most recent trace for the given aircraft and use-case,
    /// or null if never recorded.
    /// </summary>
    public PointsPipelineTrace? GetLatest(string icao24, TrackUseCase useCase)
    {
        _traces.TryGetValue(MakeKey(icao24, useCase), out var t);
        return t;
    }

    /// <summary>
    /// Returns both follow and full-track traces for <paramref name="icao24"/>
    /// together with a computed divergence analysis.
    /// </summary>
    public (PointsPipelineTrace? Follow, PointsPipelineTrace? Full, TracesDivergence? Divergence)
        GetDiagnostics(string icao24)
    {
        var follow = GetLatest(icao24, TrackUseCase.FollowLive);
        var full   = GetLatest(icao24, TrackUseCase.FullTrack);
        var div    = (follow is not null && full is not null)
                     ? ComputeDivergence(follow, full)
                     : null;
        return (follow, full, div);
    }

    // ── Divergence computation ────────────────────────────────────────────────

    public static TracesDivergence ComputeDivergence(
        PointsPipelineTrace follow,
        PointsPipelineTrace full,
        double thresholdM = 200.0)
    {
        var sourcesDiffer     = follow.TierServed != full.TierServed;
        var entryDiffer       = follow.HttpRoute  != full.HttpRoute;
        var windowsDiffer     = Math.Abs(follow.WindowSec - full.WindowSec) > 5;
        var stepsDiffer       = follow.StepSeconds != full.StepSeconds;
        var densityDiffers    = follow.PointsOut   != full.PointsOut;

        // Spatial divergence: match follow sample points to full by nearest UTC timestamp
        double maxDist  = 0, sumDist = 0;
        int    aboveT   = 0, matchCount = 0;
        DateTime? worstTs = null; double? worstFLat = null, worstFLon = null, worstTLat = null, worstTLon = null, worstDelta = null;

        var followPts = follow.SampleFirst5.Concat(follow.SampleLast5).ToArray();
        var fullPts   = full.SampleFirst5.Concat(full.SampleLast5).ToArray();

        if (followPts.Length > 0 && fullPts.Length > 0)
        {
            foreach (var fp in followPts)
            {
                // Nearest by timestamp
                var nearest = fullPts
                    .OrderBy(tp => Math.Abs((tp.TimestampUtc - fp.TimestampUtc).TotalSeconds))
                    .First();

                var dtSec = Math.Abs((nearest.TimestampUtc - fp.TimestampUtc).TotalSeconds);
                if (dtSec > 60) continue; // too far apart — skip

                var d = HaversineM(fp.Lat, fp.Lon, nearest.Lat, nearest.Lon);
                sumDist += d;
                matchCount++;
                if (d > maxDist) { maxDist = d; }
                if (d > thresholdM) aboveT++;
                if (d > (worstDelta ?? 0))
                {
                    worstDelta = d; worstTs = fp.TimestampUtc;
                    worstFLat = fp.Lat; worstFLon = fp.Lon;
                    worstTLat = nearest.Lat; worstTLon = nearest.Lon;
                }
            }
        }

        var meanDist = matchCount > 0 ? sumDist / matchCount : 0;

        return new TracesDivergence(
            SourcesDiffer:        sourcesDiffer,
            EntryPointsDiffer:    entryDiffer,
            WindowsDiffer:        windowsDiffer,
            FollowWindowSec:      follow.WindowSec,
            FullTrackWindowSec:   full.WindowSec,
            StepsDiffer:          stepsDiffer,
            FollowStep:           follow.StepSeconds,
            FullTrackStep:        full.StepSeconds,
            DensityDiffers:       densityDiffers,
            FollowPointsOut:      follow.PointsOut,
            FullTrackPointsOut:   full.PointsOut,
            MaxDistanceM:         Math.Round(maxDist,  2),
            MeanDistanceM:        Math.Round(meanDist, 2),
            PointsAboveThreshold: aboveT,
            ThresholdM:           thresholdM,
            WorstTimestampUtc:    worstTs,
            WorstFollowLat:       worstFLat,
            WorstFollowLon:       worstFLon,
            WorstFullLat:         worstTLat,
            WorstFullLon:         worstTLon,
            WorstDeltaM:          worstDelta is null ? null : Math.Round(worstDelta.Value, 2),
            FollowFirst5:         follow.SampleFirst5,
            FollowLast5:          follow.SampleLast5,
            FullFirst5:           full.SampleFirst5,
            FullLast5:            full.SampleLast5
        );
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private static string MakeKey(string icao24, TrackUseCase useCase)
        => $"{icao24.Trim().ToLowerInvariant()}:{useCase}";

    private static double HaversineM(double lat1, double lon1, double lat2, double lon2)
    {
        const double R = 6_371_000.0;
        var dLat = (lat2 - lat1) * Math.PI / 180.0;
        var dLon = (lon2 - lon1) * Math.PI / 180.0;
        var a    = Math.Sin(dLat / 2) * Math.Sin(dLat / 2)
                 + Math.Cos(lat1 * Math.PI / 180.0) * Math.Cos(lat2 * Math.PI / 180.0)
                 * Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
        return R * 2 * Math.Atan2(Math.Sqrt(a), Math.Sqrt(1 - a));
    }

    private void Purge()
    {
        var cutoff = DateTime.UtcNow - PurgeAge;
        foreach (var kv in _traces.Where(kv => kv.Value.CapturedAtUtc < cutoff).ToList())
            _traces.TryRemove(kv.Key, out _);

        // Hard cap
        if (_traces.Count > MaxAircraft * 2)
        {
            var oldest = _traces
                .OrderBy(kv => kv.Value.CapturedAtUtc)
                .Take(_traces.Count - MaxAircraft * 2)
                .Select(kv => kv.Key)
                .ToList();
            foreach (var key in oldest)
                _traces.TryRemove(key, out _);
        }
    }
}



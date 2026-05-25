using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

// ─── Minimal store interface (enables unit-testing without the real store) ────

/// <summary>
/// The subset of <see cref="TrajectoryStoreService"/> consumed by
/// <see cref="SmoothedTrafficSamplerService"/>.  Extracted as an interface so
/// the sampler can be unit-tested with a simple fake.
/// </summary>
public interface ITrajectoryStore
{
    /// <summary>Read-only snapshot of all active trajectories.</summary>
    IReadOnlyDictionary<string, AircraftTrajectory> GetAll();

    /// <summary>Returns the full trajectory for one aircraft, or null if unknown.</summary>
    AircraftTrajectory? GetTrajectory(string icao24);
}

/// <summary>
/// Provides lightweight traffic snapshots derived entirely from smoothed
/// (Gaussian + Chaikin pre-processed) track data.
///
/// <para>
/// <b>Why this exists</b><br/>
/// <see cref="TrafficBufferService"/> stores raw <see cref="AircraftState"/> objects
/// polled from OpenSky.  Those coordinates are individual ADS-B samples at ~30-second
/// granularity, subject to GPS jitter and outliers.  Callers wanting
/// map-animation-quality positions must derive them from the smoothed track instead.
/// </para>
///
/// <para>
/// <b>Design</b><br/>
/// For each aircraft that has a smoothed track in <see cref="TrajectoryStoreService"/>,
/// this service performs a single binary-search over the pre-built
/// <see cref="AircraftTrajectory.SmoothedPoints"/> list to find the two raw-valid
/// anchor points that bracket <c>snapshotTime</c>, then linearly interpolates
/// between them.  No Catmull-Rom computation happens at request time — all
/// smoothing was already done during <see cref="TrajectoryStoreService.Ingest"/>.
/// </para>
///
/// <para>
/// <b>Staleness policy</b><br/>
/// An aircraft is included only when its smoothed track has a point within
/// <see cref="MaxStalenessTolerance"/> of the requested snapshot time.
/// Aircraft whose last smoothed point is older are silently excluded and
/// logged so operators can detect feed gaps.
/// </para>
///
/// <para>
/// <b>Thread-safety</b><br/>
/// Each call takes a momentary per-aircraft lock to copy the smoothed-points
/// list, then releases the lock before doing any computation.  The resulting
/// snapshot is immutable.
/// </para>
/// </summary>
public sealed class SmoothedTrafficSamplerService
{
    /// <summary>
    /// Maximum allowed age of the newest smoothed-track point relative to
    /// the requested snapshot time before the aircraft is considered "stale"
    /// and excluded from the response.
    /// </summary>
    public static readonly TimeSpan MaxStalenessTolerance = TimeSpan.FromSeconds(90);

    /// <summary>
    /// How far back from the snapshot time to include points in the optional
    /// trail (default = 3 minutes of smoothed track at 4-second steps = 45 pts).
    /// </summary>
    public static readonly TimeSpan DefaultTrailDuration = TimeSpan.FromMinutes(3);

    private readonly ITrajectoryStore                       _store;
    private readonly IRawPresenceService                    _rawPresence;
    private readonly TrafficRevisionService                 _revision;
    private readonly ILogger<SmoothedTrafficSamplerService> _log;

    public SmoothedTrafficSamplerService(
        ITrajectoryStore                        store,
        IRawPresenceService                     rawPresence,
        TrafficRevisionService                  revision,
        ILogger<SmoothedTrafficSamplerService> log)
    {
        _store       = store;
        _rawPresence = rawPresence;
        _revision    = revision;
        _log         = log;
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Returns a snapshot of aircraft positions derived from smoothed tracks
    /// at the requested UTC time, plus an optional trailing polyline.
    ///
    /// <para>
    /// Only aircraft whose smoothed track has data within
    /// <see cref="MaxStalenessTolerance"/> of <paramref name="snapshotTime"/>
    /// are included.  Aircraft with stale or missing smoothed tracks are
    /// counted and logged but not returned.
    /// </para>
    /// </summary>
    /// <param name="snapshotTime">The UTC moment for which positions are requested.</param>
    /// <param name="includeTrail">
    ///   When <c>true</c>, each item in the result includes a
    ///   <see cref="TrafficSmoothItem.Trail"/> of smoothed positions over
    ///   the preceding <see cref="DefaultTrailDuration"/> window.
    /// </param>
    /// <returns>
    ///   Immutable list ordered by ICAO24. Never null; may be empty when
    ///   the store has not yet ingested any data.
    /// </returns>
    public IReadOnlyList<TrafficSmoothItem> GetSmoothedSnapshot(
        DateTime snapshotTime,
        bool     includeTrail = false)
        => GetSmoothedSnapshotCore(snapshotTime, isDelayed: false, includeTrail);

    /// <summary>
    /// Returns a 60-second-delayed snapshot of aircraft positions derived
    /// from smoothed tracks.
    ///
    /// <para>
    /// Semantically equivalent to <see cref="GetSmoothedSnapshot"/> but with
    /// <paramref name="delaySeconds"/> subtracted from <c>DateTime.UtcNow</c>.
    /// The returned <see cref="TrafficSmoothItem.IsDelayed"/> flag is set to
    /// <c>true</c> and <see cref="TrafficSmoothItem.DelaySeconds"/> reflects
    /// the configured delay.
    /// </para>
    /// </summary>
    /// <param name="delaySeconds">Seconds to subtract from UTC now (default = 60).</param>
    /// <param name="includeTrail">When <c>true</c>, attach trail polylines.</param>
    public IReadOnlyList<TrafficSmoothItem> GetDelayedSmoothedSnapshot(
        int  delaySeconds = 60,
        bool includeTrail = false)
    {
        var snapshotTime = DateTime.UtcNow.AddSeconds(-Math.Abs(delaySeconds));
        return GetSmoothedSnapshotCore(snapshotTime, isDelayed: true, includeTrail);
    }

    /// <summary>
    /// Returns the smoothed position of one aircraft at a specific time, or
    /// <c>null</c> when the track is missing / stale.
    ///
    /// Used by the conformity checker in the frontend synchronisation layer.
    /// </summary>
    public SmoothedPositionResult? GetPositionAt(string icao24, DateTime atUtc)
    {
        var key = icao24.Trim().ToLowerInvariant();
        var traj = _store.GetTrajectory(key);
        if (traj is null) return null;

        List<TrajectoryPoint> pts;
        lock (traj)
        {
            pts = traj.SmoothedPoints is { Count: > 0 }
                ? traj.SmoothedPoints.ToList()
                : traj.ValidPoints is { Count: > 0 }
                    ? traj.ValidPoints.ToList()
                    : [];
        }

        if (pts.Count == 0) return null;

        var pos = InterpolateAt(pts, atUtc);
        if (pos is null) return null;

        var age = atUtc - pts[^1].TimestampUtc;
        return new SmoothedPositionResult(
            Icao24:    icao24,
            Timestamp: new DateTimeOffset(atUtc, TimeSpan.Zero),
            Lat:       pos.Lat,
            Lon:       pos.Lon,
            Altitude:  pos.AltM,
            Heading:   pos.HeadingDeg,
            IsStale:   age > MaxStalenessTolerance,
            DataAge:   age);
    }

    /// <summary>
    /// Returns the smoothed trail for one aircraft over a time window ending
    /// at <paramref name="endUtc"/>, sampled at the natural granularity of
    /// the smoothed points (not re-interpolated at 4 s steps — the smoother
    /// may produce denser points via Chaikin subdivision).
    ///
    /// Returns an empty list when no smoothed track exists.
    /// </summary>
    public IReadOnlyList<TrackPoint> GetTrail(
        string   icao24,
        DateTime endUtc,
        TimeSpan? window = null)
    {
        var trailWindow = window ?? DefaultTrailDuration;
        var startUtc    = endUtc - trailWindow;
        var key         = icao24.Trim().ToLowerInvariant();
        var traj        = _store.GetTrajectory(key);
        if (traj is null) return [];

        List<TrajectoryPoint> pts;
        lock (traj)
        {
            pts = traj.SmoothedPoints is { Count: > 0 }
                ? traj.SmoothedPoints.ToList()
                : [];
        }

        return pts
            .Where(p => p.TimestampUtc >= startUtc && p.TimestampUtc <= endUtc)
            .Select(p => new TrackPoint(
                T:        new DateTimeOffset(p.TimestampUtc, TimeSpan.Zero),
                Lat:      p.Lat,
                Lon:      p.Lon,
                Altitude: p.AltM,
                Heading:  p.TrackDeg))
            .ToList();
    }

    // ─── Core implementation ──────────────────────────────────────────────────

    private IReadOnlyList<TrafficSmoothItem> GetSmoothedSnapshotCore(
        DateTime snapshotTime,
        bool     isDelayed,
        bool     includeTrail)
    {
        var all         = _store.GetAll();
        var result      = new List<TrafficSmoothItem>(all.Count);
        int cacheHit    = 0;
        int cacheMiss   = 0;
        int stale       = 0;

        // Capture the current revision once for the whole snapshot so all
        // aircraft in one response carry a consistent revision number.
        var currentRevision = _revision.Revision;

        // ── Raw-presence gate ─────────────────────────────────────────────────
        // Only aircraft that are currently visible in the raw OpenSky feed are
        // eligible for inclusion.  Aircraft that have disappeared from the raw
        // feed (landed, left the bbox, or feed gap) must not appear in smoothed
        // traffic responses even if their smoothed track is still in the store.
        // NOTE: the gate is bypassed until IsWarmedUp becomes true so that the
        // very first few seconds after startup (before the first raw poll) do not
        // suppress all aircraft from the smoothed response.
        var presenceFiltered = 0;

        foreach (var (icao24, traj) in all)
        {
            // ── Raw-presence check ────────────────────────────────────────────
            if (_rawPresence.IsWarmedUp && !_rawPresence.IsPresent(icao24))
            {
                presenceFiltered++;
                _log.LogDebug(
                    "[SmoothedSampler] {Icao24}: not in raw presence set — excluded (presence gate).",
                    icao24);
                continue;
            }

            // ── Take a snapshot of the smoothed-points list under lock ────────
            List<TrajectoryPoint> smoothed;
            lock (traj)
            {
                if (traj.SmoothedPoints is { Count: > 0 })
                {
                    smoothed = traj.SmoothedPoints.ToList();
                    cacheHit++;
                }
                else if (traj.ValidPoints is { Count: > 0 })
                {
                    // Tier 2 fallback: smoothing not yet run (first ingest cycle)
                    smoothed = traj.ValidPoints.ToList();
                    cacheMiss++;
                }
                else
                {
                    cacheMiss++;
                    continue;   // no usable data at all
                }
            }
            // Callsign comes from the RawPresenceService below (see result.Add).
            // The previous attempt to read it from traj.Points[^1].TrackDeg was a
            // copy-paste bug — TrackDeg is heading, not callsign — and the value
            // was overwritten anyway. The local has been removed entirely.

            if (smoothed.Count == 0) continue;

            // ── Staleness guard ───────────────────────────────────────────────
            var newestPt  = smoothed[^1];
            var staleness = snapshotTime - newestPt.TimestampUtc;
            if (staleness > MaxStalenessTolerance)
            {
                stale++;
                _log.LogDebug(
                    "[SmoothedSampler] {Icao24}: smoothed track is stale by {Age:F1}s — excluded from snapshot.",
                    icao24, staleness.TotalSeconds);
                continue;
            }

            // ── Interpolate position at snapshotTime ──────────────────────────
            var pos = InterpolateAt(smoothed, snapshotTime);
            if (pos is null) continue;

            // ── Build optional trail ──────────────────────────────────────────
            TrackPoint[]? trail = null;
            if (includeTrail)
            {
                var trailStart = snapshotTime - DefaultTrailDuration;
                trail = smoothed
                    .Where(p => p.TimestampUtc >= trailStart && p.TimestampUtc <= snapshotTime)
                    .Select(p => new TrackPoint(
                        T:        new DateTimeOffset(p.TimestampUtc, TimeSpan.Zero),
                        Lat:      p.Lat,
                        Lon:      p.Lon,
                        Altitude: p.AltM,
                        Heading:  p.TrackDeg))
                    .ToArray();

                if (trail.Length == 0) trail = null;
            }

            // Derive delay in seconds between snapshotTime and now
            var delayS = isDelayed
                ? (int)Math.Round((DateTime.UtcNow - snapshotTime).TotalSeconds)
                : 0;

            result.Add(new TrafficSmoothItem(
                Icao24:        icao24.ToUpperInvariant(),
                Callsign:      _rawPresence.GetCallsign(icao24),
                Lat:           pos.Lat,
                Lon:           pos.Lon,
                Altitude:      pos.AltM,
                Heading:       pos.HeadingDeg,
                GroundSpeed:   pos.SpeedMs,
                Timestamp:     new DateTimeOffset(
                                   DateTime.SpecifyKind(
                                       snapshotTime.AddTicks(
                                           -(snapshotTime.Ticks % TimeSpan.TicksPerSecond)),
                                       DateTimeKind.Utc),
                                   TimeSpan.Zero),
                IsDelayed:     isDelayed,
                DelaySeconds:  delayS,
                DataQuality:   staleness > TimeSpan.Zero && staleness <= MaxStalenessTolerance
                                   ? "interpolated"
                                   : "smoothed",
                Trail:         trail,
                // ── Track freshness metadata ──────────────────────────────────
                // Enables frontends to detect when new smoothed points are
                // available and trigger an incremental track refresh.
                TrackLastPointTimeUtc: new DateTimeOffset(
                    DateTime.SpecifyKind(newestPt.TimestampUtc, DateTimeKind.Utc),
                    TimeSpan.Zero),
                TrackRevision:   currentRevision,
                TrackPointCount: smoothed.Count));
        }

        _log.LogDebug(
            "[SmoothedSampler] Snapshot at {Time:HH:mm:ss.fff} UTC: " +
            "{Ok} aircraft included, {Miss} no-data, {Stale} stale, " +
            "{Presence} absent-from-raw-feed, trail={Trail}.",
            snapshotTime, result.Count, cacheMiss, stale, presenceFiltered, includeTrail);

        return result
            .OrderBy(a => a.Icao24, StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    // ─── Binary-search interpolation ──────────────────────────────────────────

    /// <summary>
    /// Linearly interpolates (lat, lon, alt, heading, speed) between the two
    /// points that bracket <paramref name="atUtc"/>.
    ///
    /// <list type="bullet">
    ///   <item>Returns the first/last point when <paramref name="atUtc"/> is
    ///         before/after the track range, provided the gap is within
    ///         <see cref="MaxStalenessTolerance"/>.</item>
    ///   <item>Returns <c>null</c> when the list is empty.</item>
    /// </list>
    ///
    /// Uses binary search — O(log n) — safe for tracks with hundreds of points.
    /// Public to allow direct unit-testing of the pure interpolation logic.
    /// </summary>
    public static InterpolatedPointLite? InterpolateAt(
        IReadOnlyList<TrajectoryPoint> pts,
        DateTime                       atUtc)
    {
        if (pts.Count == 0) return null;

        // Before-range: clamp to first point if within staleness window
        if (atUtc <= pts[0].TimestampUtc)
        {
            var gap = pts[0].TimestampUtc - atUtc;
            return gap <= MaxStalenessTolerance
                ? Lite(pts[0], pts[0].TimestampUtc)
                : null;
        }

        // After-range: clamp to last point if within staleness window
        if (atUtc >= pts[^1].TimestampUtc)
        {
            var gap = atUtc - pts[^1].TimestampUtc;
            return gap <= MaxStalenessTolerance
                ? Lite(pts[^1], pts[^1].TimestampUtc)
                : null;
        }

        // Binary search for the lower-bracket index
        int lo = 0, hi = pts.Count - 2;
        while (lo < hi)
        {
            var mid = (lo + hi + 1) / 2;
            if (pts[mid].TimestampUtc <= atUtc)
                lo = mid;
            else
                hi = mid - 1;
        }

        var a    = pts[lo];
        var b    = pts[lo + 1];
        var span = (b.TimestampUtc - a.TimestampUtc).TotalSeconds;

        if (span <= 0) return Lite(a, atUtc);

        var alpha = (atUtc - a.TimestampUtc).TotalSeconds / span;
        alpha = Math.Clamp(alpha, 0.0, 1.0);

        return new InterpolatedPointLite(
            Lat:       Lerp(a.Lat,     b.Lat,     alpha),
            Lon:       Lerp(a.Lon,     b.Lon,     alpha),
            AltM:      LerpN(a.AltM,   b.AltM,    alpha),
            HeadingDeg:LerpAngleN(a.TrackDeg, b.TrackDeg, alpha),
            SpeedMs:   LerpN(a.SpeedMs, b.SpeedMs, alpha));
    }

    // ─── Math helpers ─────────────────────────────────────────────────────────

    private static InterpolatedPointLite Lite(TrajectoryPoint p, DateTime _) =>
        new(p.Lat, p.Lon, p.AltM, p.TrackDeg, p.SpeedMs);

    private static double Lerp(double a, double b, double t) => a + t * (b - a);

    private static double? LerpN(double? a, double? b, double t)
        => a.HasValue && b.HasValue ? a.Value + t * (b.Value - a.Value) : a ?? b;

    /// <summary>
    /// Angle-aware lerp: takes the shortest path around the 0°/360° wrap.
    /// Returns null when both inputs are null.
    /// </summary>
    private static double? LerpAngleN(double? a, double? b, double t)
    {
        if (!a.HasValue && !b.HasValue) return null;
        if (!a.HasValue) return b;
        if (!b.HasValue) return a;

        var delta = ((b.Value - a.Value + 540.0) % 360.0) - 180.0;
        return (a.Value + t * delta + 360.0) % 360.0;
    }
}

/// <summary>
/// Lightweight interpolated-position result used internally by
/// <see cref="SmoothedTrafficSamplerService"/> and its tests.
/// </summary>
/// <param name="Lat">Interpolated latitude (degrees).</param>
/// <param name="Lon">Interpolated longitude (degrees).</param>
/// <param name="AltM">Interpolated barometric altitude (metres MSL), or null.</param>
/// <param name="HeadingDeg">Interpolated heading (0–360°), or null.</param>
/// <param name="SpeedMs">Interpolated ground speed (m/s), or null.</param>
public sealed record InterpolatedPointLite(
    double  Lat,
    double  Lon,
    double? AltM,
    double? HeadingDeg,
    double? SpeedMs
);

/// <summary>
/// Result of a single-aircraft position query from
/// <see cref="SmoothedTrafficSamplerService.GetPositionAt"/>.
/// </summary>
public sealed record SmoothedPositionResult(
    string         Icao24,
    DateTimeOffset Timestamp,
    double         Lat,
    double         Lon,
    double?        Altitude,
    double?        Heading,
    bool           IsStale,
    TimeSpan       DataAge
);





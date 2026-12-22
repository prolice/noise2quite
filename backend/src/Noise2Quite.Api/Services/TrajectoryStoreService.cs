using System.Collections.Concurrent;
using System.Diagnostics;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Common;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Central in-memory trajectory store.
///
/// Responsibilities:
///   • Accept raw OpenSky state snapshots (every 30 s) and append validated points
///     to per-aircraft sliding-window trajectories.
///   • Expose trajectory data to <see cref="TrajectoryInterpolationService"/> and
///     the <c>TracksEndpoints</c> API.
///   • Enforce a configurable sliding-window and TTL purge.
///
/// Thread-safety:
///   The outer <see cref="ConcurrentDictionary{TKey,TValue}"/> provides safe
///   per-aircraft bucket access.  Each <see cref="AircraftTrajectory"/> is
///   mutated only under a per-aircraft <c>lock</c>.
/// </summary>
public sealed class TrajectoryStoreService : ITrajectoryStore
{
    private readonly OutlierFilterService               _filter;
    private readonly PathSmootherService                _smoother;
    private readonly TrajectoryInterpolationService     _interpolator;
    private readonly TrajectoryStoreOptions             _opts;
    private readonly OutlierFilterOptions               _filterOpts;
    private readonly ILogger<TrajectoryStoreService>    _log;
    private readonly TrackDiagnosticsService            _diag;
    private readonly TrafficRevisionService             _revision;

    private readonly ConcurrentDictionary<string, AircraftTrajectory> _tracks
        = new(StringComparer.OrdinalIgnoreCase);

    // Background purge runs every minute
    private readonly Timer _purgeTimer;

    public TrajectoryStoreService(
        OutlierFilterService             filter,
        PathSmootherService              smoother,
        TrajectoryInterpolationService   interpolator,
        IOptions<TrajectoryStoreOptions> opts,
        IOptions<OutlierFilterOptions>   filterOpts,
        ILogger<TrajectoryStoreService>  log,
        TrackDiagnosticsService          diag,
        TrafficRevisionService           revision)
    {
        _filter      = filter;
        _smoother    = smoother;
        _interpolator = interpolator;
        _opts        = opts.Value;
        _filterOpts  = filterOpts.Value;
        _log         = log;
        _diag        = diag;
        _revision    = revision;
        _purgeTimer  = new Timer(_ => Purge(), null,
            TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(1));
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Ingest a new batch of aircraft states (one OpenSky poll = one call).
    ///
    /// Per-aircraft steps:
    ///   1. Append the new raw point (always stored, even if it turns out to be
    ///      an outlier — the full history is needed for re-evaluation).
    ///   2. Trim the sliding window.
    ///
    /// After all raw points are appended, for every aircraft that appeared in
    /// this batch:
    ///   3. Re-evaluate the FULL history outlier flags from scratch
    ///      (<see cref="OutlierFilterService.ReEvaluateOutliers"/>).
    ///      This corrects previously-mistaken flags when a new point confirms
    ///      a GPS jump was real or resolves a momentary position glitch.
    ///   4. Rebuild <see cref="AircraftTrajectory.SmoothedPoints"/> using
    ///      <see cref="PathSmootherService.Smooth"/> so the interpolator always
    ///      has a fresh, smooth path.
    ///
    /// Returns the valid (non-outlier, airborne) states for downstream
    /// noise computation — determined from the freshly-re-evaluated flags.
    /// </summary>
    public IReadOnlyList<AircraftState> Ingest(
        IReadOnlyList<AircraftState> states,
        DateTime                     capturedAtUtc)
    {
        // ── Phase 1: append raw points ────────────────────────────────────────
        var touchedKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var ac in states)
        {
            if (ac.Latitude is null || ac.Longitude is null) continue;

            var trajectory = _tracks.GetOrAdd(ac.Icao24,
                key => new AircraftTrajectory(key, capturedAtUtc));

            lock (trajectory)
            {
                // Append with a preliminary outlier check (will be corrected in phase 2).
                // capturedAtUtc is needed so the speed-aware filter can reject teleports
                // while still accepting legitimate transits after coverage gaps.
                TrajectoryPoint? lastGoodPoint = trajectory.Points.LastOrDefault(p => !p.IsOutlier);
                var isOutlier = _filter.IsOutlier(ac, lastGoodPoint, capturedAtUtc);

                var point = new TrajectoryPoint(
                    TimestampUtc: capturedAtUtc,
                    Lat:          ac.Latitude.Value,
                    Lon:          ac.Longitude.Value,
                    AltM:         ac.BaroAltitude,
                    SpeedMs:      ac.Velocity,
                    TrackDeg:     ac.TrueTrack,
                    OnGround:     ac.OnGround,
                    IsOutlier:    isOutlier,
                    VerticalRateMs: ac.VerticalRate);

                trajectory.Points.Add(point);
                trajectory.LastSeenUtc = capturedAtUtc;

                // Trim to sliding window
                var cutoff = capturedAtUtc - TimeSpan.FromMinutes(_opts.WindowMinutes);
                while (trajectory.Points.Count > 0 && trajectory.Points[0].TimestampUtc < cutoff)
                    trajectory.Points.RemoveAt(0);
            }

            touchedKeys.Add(ac.Icao24);
        }

        // ── Phase 2: re-evaluate full history + smooth for every touched aircraft ──
        var validForNoise = new List<AircraftState>(states.Count);

        foreach (var key in touchedKeys)
        {
            if (!_tracks.TryGetValue(key, out var trajectory)) continue;

            var sw = Stopwatch.StartNew();
            List<TrajectoryPoint> validPts;
            List<TrajectoryPoint> smoothedPts;
            int                   rawTotal;

            lock (trajectory)
            {
                // 2a. Re-evaluate outlier flags across the full history
                _filter.ReEvaluateOutliers(trajectory);

                rawTotal = trajectory.Points.Count;

                // 2b. Extract valid (non-outlier, non-ground) points for smoothing
                validPts = trajectory.Points
                    .Where(p => !p.IsOutlier && !p.OnGround)
                    .ToList();

                // 2c. Cache the valid point list (tier 2 — Interpolated)
                trajectory.ValidPoints = validPts;

                // 2d. Rebuild smoothed path (tier 3 — SmoothedInterpolated)
                trajectory.SmoothedPoints = _smoother.Smooth(validPts);
                smoothedPts = trajectory.SmoothedPoints;

                _log.LogTrace(
                    "[TrajectoryStore] {Icao24}: {Raw} pts → {Valid} valid → {Smooth} smoothed.",
                    key, rawTotal, validPts.Count, smoothedPts.Count);
            }

            sw.Stop();

            // ── Capture diagnostics ─────────────────────────────────────────
            _diag.Record(BuildDiagnostics(key, capturedAtUtc, trajectory,
                rawTotal, validPts, smoothedPts, sw.ElapsedMilliseconds));
        }

        // ── Determine valid-for-noise states from re-evaluated flags ─────────
        // We use the freshest non-outlier, airborne state for each touched aircraft.
        foreach (var ac in states)
        {
            if (ac.OnGround) continue;
            if (ac.Latitude is null || ac.Longitude is null) continue;
            if (!_tracks.TryGetValue(ac.Icao24, out var traj)) continue;

            lock (traj)
            {
                // The last point for this aircraft is the one we just added
                var last = traj.Points.LastOrDefault(p =>
                    p.TimestampUtc == capturedAtUtc && !p.OnGround);
                if (last is not null && !last.IsOutlier)
                    validForNoise.Add(ac);
            }
        }

        // ── Increment traffic revision so frontends know smoothed tracks are stale ──
        var rev = _revision.Increment();
        _log.LogDebug("[TrajectoryStore] Revision incremented to {Rev} after ingest of {N} aircraft.",
            rev, touchedKeys.Count);

        return validForNoise;
    }

    /// <summary>Returns the full trajectory for one aircraft, or null if unknown.</summary>
    public AircraftTrajectory? GetTrajectory(string icao24)
        => _tracks.TryGetValue(icao24.Trim().ToLowerInvariant(), out var t) ? t : null;

    /// <summary>Read-only snapshot of all active trajectories.</summary>
    public IReadOnlyDictionary<string, AircraftTrajectory> GetAll()
        => _tracks;

    /// <summary>
    /// <b>Tier 1 — Raw (30 s)</b>
    /// Returns the full raw point list for <paramref name="icao24"/>,
    /// including outlier-flagged points.  Use when the caller needs the
    /// unprocessed ADS-B history.
    /// </summary>
    public IReadOnlyList<TrajectoryPoint> GetRawPoints(string icao24)
    {
        if (!_tracks.TryGetValue(icao24.Trim().ToLowerInvariant(), out var t))
            return [];

        lock (t) { return t.Points.ToList(); }
    }

    /// <summary>
    /// <b>Tier 2 — Interpolated (4 s)</b>
    /// Returns Catmull-Rom interpolated positions at 4-second steps derived
    /// from the <i>raw valid</i> (non-outlier, airborne) points — no
    /// Gaussian/Chaikin pre-smoothing.
    ///
    /// Falls back to the raw valid list when <see cref="AircraftTrajectory.ValidPoints"/>
    /// has not yet been populated (first ever call before the first ingest).
    /// </summary>
    public IReadOnlyList<InterpolatedPoint> GetInterpolatedPoints(
        string    icao24,
        DateTime  fromUtc,
        DateTime  toUtc,
        TimeSpan? stepSize = null)
    {
        if (!_tracks.TryGetValue(icao24.Trim().ToLowerInvariant(), out var t))
            return [];

        IReadOnlyList<TrajectoryPoint> source;
        lock (t)
        {
            source = (t.ValidPoints is { Count: > 0 }
                ? t.ValidPoints
                : t.Points.Where(p => !p.IsOutlier).ToList())
                as IReadOnlyList<TrajectoryPoint> ?? [];
        }

        return _interpolator.Interpolate(source, fromUtc, toUtc, stepSize,
            PositionTier.Interpolated);
    }

    /// <summary>
    /// <b>Tier 3 — Smooth Interpolated (4 s)</b>
    /// Returns Catmull-Rom interpolated positions at 4-second steps derived
    /// from the <i>Gaussian + Chaikin smoothed</i> valid points.
    /// This is the highest-quality tier and is preferred for noise computation.
    ///
    /// Falls back to <see cref="GetInterpolatedPoints"/> when
    /// <see cref="AircraftTrajectory.SmoothedPoints"/> is not yet available.
    /// </summary>
    public IReadOnlyList<InterpolatedPoint> GetSmoothedInterpolatedPoints(
        string    icao24,
        DateTime  fromUtc,
        DateTime  toUtc,
        TimeSpan? stepSize = null)
    {
        if (!_tracks.TryGetValue(icao24.Trim().ToLowerInvariant(), out var t))
            return [];

        IReadOnlyList<TrajectoryPoint> source;
        lock (t)
        {
            if (t.SmoothedPoints is { Count: > 0 })
                source = t.SmoothedPoints.AsReadOnly();
            else if (t.ValidPoints is { Count: > 0 })
                source = t.ValidPoints;
            else
                source = t.Points.Where(p => !p.IsOutlier).ToList();
        }

        return _interpolator.Interpolate(source, fromUtc, toUtc, stepSize,
            PositionTier.SmoothedInterpolated);
    }

    /// <summary>
    /// Returns the smoothed trajectory for <paramref name="icao24"/>.
    /// Uses <see cref="AircraftTrajectory.SmoothedPoints"/> when available
    /// (rebuilt after every OpenSky poll by <see cref="PathSmootherService"/>),
    /// falling back to the raw non-outlier points for aircraft whose first
    /// smoothing pass has not yet run.
    ///
    /// <para>
    /// Prefer the explicit tier methods (<see cref="GetRawPoints"/>,
    /// <see cref="GetInterpolatedPoints"/>, <see cref="GetSmoothedInterpolatedPoints"/>)
    /// for new code.  This overload is kept for backward compatibility.
    /// </para>
    /// </summary>
    public IReadOnlyList<TrajectoryPoint> GetValidPoints(string icao24)
    {
        if (!_tracks.TryGetValue(icao24.Trim().ToLowerInvariant(), out var t))
            return [];

        lock (t)
        {
            // Prefer the smoothed path — it is rebuilt on every ingest so it
            // always reflects the full history re-evaluation + Chaikin pass.
            if (t.SmoothedPoints is { Count: > 0 })
                return t.SmoothedPoints.AsReadOnly();

            // Fallback: raw valid points (first ever call before smoothing ran)
            return t.Points.Where(p => !p.IsOutlier).ToList();
        }
    }

    // ─── Diagnostics builder ──────────────────────────────────────────────────

    /// <summary>
    /// Constructs a diagnostics snapshot from the results of one ingest cycle.
    /// Called under NO lock — all data is captured from already-computed local
    /// copies (rawTotal, validPts, smoothedPts).
    /// </summary>
    private IngestDiagnosticsSnapshot BuildDiagnostics(
        string                   icao24,
        DateTime                 capturedAt,
        AircraftTrajectory       trajectory,
        int                      rawTotal,
        List<TrajectoryPoint>    validPts,
        List<TrajectoryPoint>    smoothedPts,
        long                     elapsedMs)
    {
        // ── Outlier breakdown ─────────────────────────────────────────────────
        // Re-scan the raw points list for reason buckets.
        // This is a O(N) scan of the in-memory ring buffer — negligible cost
        // at the point counts typical for a 24-hour window (≤ 2 880 pts).
        int altCeiling = 0, speedCeiling = 0, posJump = 0, onGround = 0;
        TrajectoryPoint? lastValid = null;
        IReadOnlyList<TrajectoryPoint> rawSnapshot;
        lock (trajectory) { rawSnapshot = trajectory.Points.ToList(); }

        foreach (var p in rawSnapshot)
        {
            if (p.OnGround)                                              { onGround++; continue; }
            if (p.AltM   is { } a && a > _filterOpts.MaxAltitudeM)      { altCeiling++;  continue; }
            if (p.SpeedMs is { } s && s > _filterOpts.MaxSpeedMs)        { speedCeiling++; continue; }
            if (lastValid is not null)
            {
                var km = Geo.HaversineKm(lastValid.Lat, lastValid.Lon, p.Lat, p.Lon);
                if (km > _filterOpts.MaxPositionJumpKm) { posJump++; continue; }
            }
            if (!p.IsOutlier) lastValid = p;
        }

        int outliersRejected = rawTotal - validPts.Count - onGround;

        // ── Gap statistics ────────────────────────────────────────────────────
        var gaps = new List<double>(validPts.Count);
        for (var i = 1; i < validPts.Count; i++)
            gaps.Add((validPts[i].TimestampUtc - validPts[i - 1].TimestampUtc).TotalSeconds);

        gaps.Sort();
        double gapAvg = gaps.Count > 0 ? gaps.Average() : 0;
        double gapP50 = Percentile(gaps, 0.50);
        double gapP90 = Percentile(gaps, 0.90);
        double gapMax = gaps.Count > 0 ? gaps.Max() : 0;

        double coverageSec = validPts.Count >= 2
            ? (validPts[^1].TimestampUtc - validPts[0].TimestampUtc).TotalSeconds
            : 0;

        // ── Tier decision ─────────────────────────────────────────────────────
        int    tierChosen;
        string tierLabel;
        string[] reasons;

        if (smoothedPts.Count >= 2)
        {
            tierChosen = 3;
            tierLabel  = "SmoothedInterpolated";
            reasons    =
            [
                $"SmoothedPoints has {smoothedPts.Count} pts — Gaussian+Chaikin smoothing applied.",
                $"ValidPoints: {validPts.Count} non-outlier airborne samples available.",
                $"Track quality: {TrajectoryInterpolationService.ComputeQuality(validPts)}.",
            ];
        }
        else if (validPts.Count > 0)
        {
            tierChosen = 2;
            tierLabel  = "Interpolated";
            reasons    =
            [
                $"SmoothedPoints empty (input had {validPts.Count} pt(s), need ≥2 for Chaikin).",
                $"Falling back to Tier 2: {validPts.Count} raw-valid points available for interpolation.",
                $"Track quality: {TrajectoryInterpolationService.ComputeQuality(validPts)}.",
            ];
        }
        else
        {
            tierChosen = 1;
            tierLabel  = "Raw";
            reasons    =
            [
                "No valid (non-outlier, airborne) points — cannot interpolate.",
                $"Total raw points: {rawTotal}, all rejected (outliers/ground).",
                "Consumers receive the raw ADS-B sample as-is (Tier 1).",
            ];
        }

        return new IngestDiagnosticsSnapshot(
            Icao24:                icao24,
            CapturedAtUtc:         capturedAt,
            RawPointsTotal:        rawTotal,
            ValidPointsCount:      validPts.Count,
            SmoothedPointsCount:   smoothedPts.Count,
            OutliersRejected:      outliersRejected,
            OutliersAltCeiling:    altCeiling,
            OutliersSpeedCeiling:  speedCeiling,
            OutliersPositionJump:  posJump,
            OutliersOnGround:      onGround,
            GapAvgSec:             Math.Round(gapAvg, 2),
            GapP50Sec:             Math.Round(gapP50, 2),
            GapP90Sec:             Math.Round(gapP90, 2),
            GapMaxSec:             Math.Round(gapMax, 2),
            CoverageWindowSec:     Math.Round(coverageSec, 0),
            InterpolationRatio:    rawTotal > 0 ? Math.Round((double)validPts.Count / rawTotal, 3) : 0,
            SmoothingApplied:      smoothedPts.Count >= 2,
            ChaikinIterations:     smoothedPts.Count >= 2 ? 2 : 0,
            GaussianWeights:       [0.274, 0.452, 0.274],
            SmoothingAlgorithm:    "Gaussian (σ=1, k=3) + Chaikin (Q=0.25, R=0.75, iter=2)",
            TierChosen:            tierChosen,
            TierLabel:             tierLabel,
            TierReasons:           reasons,
            ProcessingMs:          elapsedMs
        );
    }

    private static double Percentile(List<double> sorted, double p)
    {
        if (sorted.Count == 0) return 0;
        if (sorted.Count == 1) return sorted[0];
        var idx = (sorted.Count - 1) * p;
        var lo  = (int)Math.Floor(idx);
        var hi  = Math.Min(lo + 1, sorted.Count - 1);
        return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
    }

    // ─── Purge ────────────────────────────────────────────────────────────────

    private void Purge()
    {
        var ttlCutoff = DateTime.UtcNow - TimeSpan.FromMinutes(_opts.MaxTtlMinutes);
        var removed   = 0;

        foreach (var key in _tracks.Keys.ToList())
        {
            if (_tracks.TryGetValue(key, out var t) && t.LastSeenUtc < ttlCutoff)
            {
                _tracks.TryRemove(key, out _);
                removed++;
            }
        }

        if (removed > 0)
            _log.LogDebug("[TrajectoryStore] Purged {N} stale tracks.", removed);
    }
}

// ─── Options ──────────────────────────────────────────────────────────────────

/// <summary>Configures <see cref="TrajectoryStoreService"/>.</summary>
public sealed class TrajectoryStoreOptions
{
    public const string Section = "TrajectoryStore";

    /// <summary>Sliding window kept per aircraft (minutes). Default = 1440 min (24h).</summary>
    public int WindowMinutes { get; init; } = 1440;

    /// <summary>Maximum age of an aircraft not seen before its track is purged (minutes). Default = 1440 min (24h).</summary>
    public int MaxTtlMinutes { get; init; } = 1440;
}



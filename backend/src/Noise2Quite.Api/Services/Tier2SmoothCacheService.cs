using System.Collections.Concurrent;
using Noise2Quite.Api.Common;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

// ─── Snapshot entry for one aircraft in Tier 2 ───────────────────────────────

/// <summary>
/// A single aircraft entry in the Tier 2 smooth cache.
/// Records the position chosen at Tdisplay, its recent backward trail, and a
/// forward look-ahead trail that covers the 60 s display lag window.
/// </summary>
public sealed record Tier2Entry(
    string                           Icao24,
    InterpolatedPoint                Position,
    IReadOnlyList<InterpolatedPoint> Trail,
    /// <summary>Which data tier this position came from (Tier2/Tier1/Raw).</summary>
    PositionDataTier                 TierUsed,
    /// <summary>
    /// The first point strictly after p0 (t &gt; p0.TimestampUtc).
    /// Used to compute the heading bearing(p0 → p1).
    /// Null when no such point exists in the tier's cache.
    /// </summary>
    InterpolatedPoint?               NextPoint    = null,
    /// <summary>
    /// Points strictly after p0, ordered ascending by time.
    /// Covers ~[Tdisplay .. serverNow] so the frontend animation loop always
    /// has 60 s of look-ahead data beyond the display position.
    /// Empty when no forward data is available.
    /// </summary>
    IReadOnlyList<InterpolatedPoint>? ForwardTrail = null,
    /// <summary>Ground speed (m/s) at the position, or null when unknown.</summary>
    double? SpeedMps = null,
    /// <summary>Vertical rate (m/s, positive = climbing), or null when unknown.</summary>
    double? VerticalRateMps = null,
    bool    OnGround = false
);

/// <summary>Which fallback tier was used to resolve a Tier 2 entry.</summary>
public enum PositionDataTier
{
    /// <summary>Came from the Tier 2 smooth cache itself.</summary>
    Tier2Smooth,
    /// <summary>Fell back to the Tier 1 interpolated cache.</summary>
    Tier1Interpolated,
    /// <summary>Fell back to raw ADS-B points in the trajectory store.</summary>
    RawTrajectory,
}

// ─── Atomic cache snapshot ────────────────────────────────────────────────────

/// <summary>
/// Immutable snapshot of the entire Tier 2 smooth cache as computed by one
/// POST /api/traffic/window/smooth-cache call.
/// </summary>
public sealed record Tier2Snapshot(
    DateTimeOffset                        ComputedAtUtc,
    DateTimeOffset                        DisplayTimeUtc,
    int                                   DisplayLagSeconds,
    IReadOnlyDictionary<string, Tier2Entry> Entries
);

// ─────────────────────────────────────────────────────────────────────────────

/// <summary>
/// Tier 2 Smooth Cache — the single source of truth for the viewport.
///
/// <b>Freeze invariant</b><br/>
/// At any moment, Tdisplay = nowUtc − displayLagSeconds (default 60 s).
/// When <see cref="Compute"/> is called, the cache is atomically replaced
/// with a new snapshot of entries whose position timestamp ≤ Tdisplay.
/// Previous snapshots are discarded; the "frozen" guarantee is enforced by
/// the fact that, once a point is "behind" Tdisplay at query time, the
/// Tier 1 source from which it was derived can no longer generate a
/// <i>different</i> value for that past instant.
///
/// <b>Fallback chain</b> (per aircraft, at Tdisplay):<br/>
///   1. Tier 2 smooth cache — latest point with t ≤ Tdisplay.<br/>
///   2. Tier 1 interpolated cache — latest point with t ≤ Tdisplay.<br/>
///   3. Raw trajectory store — latest raw point with t ≤ Tdisplay.<br/>
///   4. None found → aircraft is omitted from the snapshot.
///
/// <b>Thread-safety</b><br/>
/// The current snapshot is a single volatile reference.
/// <see cref="Compute"/> replaces it atomically; readers take a single
/// volatile read and work on the immutable snapshot — no locks needed.
///
/// <b>Trail</b><br/>
/// Each entry carries the trail points from the same tier covering
/// [Tdisplay − TrailDuration .. Tdisplay].  Max trail points is configurable.
/// </summary>
public sealed class Tier2SmoothCacheService
{
    /// <summary>How far back to include in each aircraft's trail.</summary>
    public static readonly TimeSpan TrailDuration = TimeSpan.FromSeconds(90);

    /// <summary>An older position is no longer shown, even if the feed has stopped.</summary>
    public static readonly TimeSpan MaxPositionAge = TimeSpan.FromSeconds(90);

    /// <summary>Maximum number of trail points per aircraft (guards payload size).</summary>
    public const int MaxTrailPoints = 30;

    /// <summary>
    /// Maximum number of forward look-ahead points per aircraft.
    /// 20 points × 4 s = 80 s of look-ahead, covering the 60 s display lag
    /// with a 20 s safety margin for poll-jitter.
    /// </summary>
    public const int MaxForwardTrailPoints = 20;

    private readonly Tier1InterpolatedCacheService        _tier1;
    private readonly TrajectoryStoreService               _rawStore;
    private readonly ILogger<Tier2SmoothCacheService>     _log;

    // Atomically replaced on every Compute call.
    private volatile Tier2Snapshot? _current;

    // Stats from the most recent Compute call.
    private long   _lastComputeMs;
    private int    _lastAircraftCount;
    private int    _lastPointCount;

    public Tier2SmoothCacheService(
        Tier1InterpolatedCacheService    tier1,
        TrajectoryStoreService           rawStore,
        ILogger<Tier2SmoothCacheService> log)
    {
        _tier1    = tier1;
        _rawStore = rawStore;
        _log      = log;
    }

    // ─── Stats ────────────────────────────────────────────────────────────────

    public long            LastComputeMs      => _lastComputeMs;
    public int             LastAircraftCount  => _lastAircraftCount;
    public int             LastPointCount     => _lastPointCount;
    public Tier2Snapshot?  CurrentSnapshot    => _current;

    // ─── Compute (POST call) ──────────────────────────────────────────────────

    /// <summary>
    /// Builds a new Tier 2 snapshot for the window
    /// [nowUtc − <paramref name="displayLagSeconds"/>s .. nowUtc].
    ///
    /// For each aircraft that has a point at or before Tdisplay in Tier 1,
    /// the closest-without-exceeding point is stored together with trail points.
    /// Aircraft with no usable point are omitted.
    ///
    /// The resulting snapshot is stored atomically and replaces the previous one.
    /// Returns the compute stats.
    /// </summary>
    public Tier2ComputeStats Compute(int displayLagSeconds = 60)
    {
        var sw          = System.Diagnostics.Stopwatch.StartNew();
        var nowUtc      = DateTimeOffset.UtcNow;
        var tdisplay    = nowUtc.AddSeconds(-displayLagSeconds);

        // Merge icao24 sets from Tier1 and the raw store so we consider all aircraft.
        var tier1Snapshot = _tier1.Snapshot();
        var allTracks     = _rawStore.GetAll();
        var allIcaos      = new HashSet<string>(tier1Snapshot.Keys, StringComparer.OrdinalIgnoreCase);
        foreach (var key in allTracks.Keys) allIcaos.Add(key);

        var entries = new Dictionary<string, Tier2Entry>(StringComparer.OrdinalIgnoreCase);
        int totalPoints = 0;

        foreach (var icao24 in allIcaos)
        {
            var entry = ResolveEntry(icao24, tdisplay, tier1Snapshot, allTracks);
            if (entry is null) continue;

            entries[icao24] = entry;
            totalPoints    += 1 + entry.Trail.Count;
        }

        var snapshot = new Tier2Snapshot(
            ComputedAtUtc:    nowUtc,
            DisplayTimeUtc:   tdisplay,
            DisplayLagSeconds: displayLagSeconds,
            Entries:          entries);

        _current = snapshot;

        sw.Stop();
        _lastComputeMs     = sw.ElapsedMilliseconds;
        _lastAircraftCount = entries.Count;
        _lastPointCount    = totalPoints;

        var stats = new Tier2ComputeStats(
            ComputedAtUtc:     nowUtc,
            DisplayTimeUtc:    tdisplay,
            DisplayLagSeconds: displayLagSeconds,
            AircraftCount:     entries.Count,
            TotalPointCount:   totalPoints,
            ComputeMs:         sw.ElapsedMilliseconds,
            Tier1CacheSize:    _tier1.LastTotalPoints,
            Tier1AircraftCount: _tier1.LastAircraftCount);

        _log.LogDebug(
            "[Tier2Cache] Computed snapshot: {Aircraft} aircraft, {Points} pts, {Ms} ms. Tdisplay={Tdisplay:O}.",
            entries.Count, totalPoints, sw.ElapsedMilliseconds, tdisplay);

        return stats;
    }

    // ─── Read (GET call) ──────────────────────────────────────────────────────

    /// <summary>
    /// Returns the current Tier 2 snapshot, or null when the cache is not yet warm.
    /// </summary>
    public Tier2Snapshot? GetCurrentSnapshot() => _current;

    /// <summary>
    /// Returns the Tier 2 entry for a single aircraft from the current snapshot,
    /// or null when the aircraft is not in the snapshot.
    /// </summary>
    public Tier2Entry? GetEntry(string icao24)
    {
        var snap = _current;
        if (snap is null) return null;
        return snap.Entries.TryGetValue(icao24.Trim().ToLowerInvariant(), out var e) ? e : null;
    }

    // ─── Entry resolver ───────────────────────────────────────────────────────

    private Tier2Entry? ResolveEntry(
        string                                                        icao24,
        DateTimeOffset                                                tdisplay,
        IReadOnlyDictionary<string, IReadOnlyList<InterpolatedPoint>> tier1Snapshot,
        IReadOnlyDictionary<string, AircraftTrajectory>               allTracks)
    {
        var key      = icao24.Trim().ToLowerInvariant();
        var tDisplay = tdisplay.UtcDateTime;

        // ── 1. Tier 1 interpolated cache ──────────────────────────────────────
        if (tier1Snapshot.TryGetValue(key, out var tier1Pts) && tier1Pts.Count > 0)
        {
            var pos = ClosestWithoutExceeding(tier1Pts, tDisplay);
            if (pos is not null && tDisplay - pos.TimestampUtc <= MaxPositionAge)
            {
                var trail        = BuildTrail(tier1Pts, tDisplay);
                var nextPoint    = FirstAfter(tier1Pts, pos.TimestampUtc);
                var heading      = nextPoint is not null
                    ? ComputeBearing(pos.Lat, pos.Lon, nextPoint.Lat, nextPoint.Lon)
                    : pos.HeadingDeg;
                if (pos.Tier == PositionTier.Raw) heading = pos.HeadingDeg;
                var posWithHeading = pos with { HeadingDeg = heading };

                // Forward trail: points strictly after p0, ascending, capped at MaxForwardTrailPoints.
                // Gives the frontend 60-80 s of look-ahead data so the animation loop can
                // interpolate smoothly within the series rather than extrapolating from the end.
                var forwardTrail = tier1Pts
                    .Where(p => p.TimestampUtc > pos.TimestampUtc)
                    .OrderBy(p => p.TimestampUtc)
                    .Take(MaxForwardTrailPoints)
                    .ToList();

                var (speed, verticalRate) = Motion(pos, nextPoint, tier1Pts);

                return new Tier2Entry(icao24, posWithHeading, trail, PositionDataTier.Tier1Interpolated,
                    nextPoint, forwardTrail, pos.SpeedMs ?? speed, pos.VerticalRateMs ?? verticalRate);
            }
        }

        // ── 2. Raw trajectory store ───────────────────────────────────────────
        if (allTracks.TryGetValue(key, out var traj))
        {
            List<TrajectoryPoint> rawPts;
            lock (traj)
            {
                rawPts = traj.WithGround(_rawStore.Level, tDisplay - MaxPositionAge, DateTime.MaxValue)
                    .OrderBy(p => p.TimestampUtc)
                    .ToList();
            }

            if (rawPts.Count > 0)
            {
                var rawPos = RawClosestWithoutExceeding(rawPts, tDisplay);
                if (rawPos is not null)
                {
                    // Find the first raw point after p0 for heading
                    var rawNext = rawPts.FirstOrDefault(p => p.TimestampUtc > rawPos.TimestampUtc);
                    var heading = rawNext is not null && _rawStore.Level != PositionTier.Raw
                        ? ComputeBearing(rawPos.Lat, rawPos.Lon, rawNext.Lat, rawNext.Lon)
                        : rawPos.TrackDeg;

                    var fakeInterp = new InterpolatedPoint(
                        TimestampUtc: rawPos.TimestampUtc,
                        Lat:          rawPos.Lat,
                        Lon:          rawPos.Lon,
                        AltM:         rawPos.AltM,
                        HeadingDeg:   heading,
                        Quality:      TrackQuality.Poor,
                        Tier:         PositionTier.Raw);

                    InterpolatedPoint? fakeNextInterp = rawNext is null ? null
                        : new InterpolatedPoint(
                            TimestampUtc: rawNext.TimestampUtc,
                            Lat:          rawNext.Lat,
                            Lon:          rawNext.Lon,
                            AltM:         rawNext.AltM,
                            HeadingDeg:   rawNext.TrackDeg,
                            Quality:      TrackQuality.Poor,
                            Tier:         PositionTier.Raw);

                    var rawTrail = rawPts
                        .Where(p => p.TimestampUtc >= tDisplay - TrailDuration
                                 && p.TimestampUtc <= tDisplay)
                        .TakeLast(MaxTrailPoints)
                        .Select(p => new InterpolatedPoint(
                            p.TimestampUtc, p.Lat, p.Lon, p.AltM, p.TrackDeg,
                            TrackQuality.Poor, PositionTier.Raw))
                        .ToList();

                    // Forward trail from raw points after p0 (raw = 15-30 s interval,
                    // fewer points but still better than nothing for the 60 s window).
                    var rawForwardTrail = rawPts
                        .Where(p => p.TimestampUtc > rawPos.TimestampUtc)
                        .Take(MaxForwardTrailPoints)
                        .Select(p => new InterpolatedPoint(
                            p.TimestampUtc, p.Lat, p.Lon, p.AltM, p.TrackDeg,
                            TrackQuality.Poor, PositionTier.Raw))
                        .ToList();

                    var (speed, verticalRate) = Motion(fakeInterp, fakeNextInterp, rawTrail);

                    return new Tier2Entry(icao24, fakeInterp, rawTrail, PositionDataTier.RawTrajectory,
                        fakeNextInterp, rawForwardTrail, rawPos.SpeedMs ?? speed, rawPos.VerticalRateMs ?? verticalRate, rawPos.OnGround);
                }
            }
        }

        // ── 3. No usable data → omit aircraft ─────────────────────────────────
        return null;
    }

    // ─── Helpers ──────────────────────────────────────────────────────────────

    /// <summary>
    /// Ground speed and vertical rate (m/s) at <paramref name="p"/>, from the segment to
    /// the next point, or from the previous point when there is no next one.
    /// Derived from the displayed track so that they always agree with it.
    /// </summary>
    public static (double? Speed, double? VerticalRate) Motion(
        InterpolatedPoint p, InterpolatedPoint? next, IReadOnlyList<InterpolatedPoint> history)
    {
        var (from, to) = next is not null
            ? (p, next)
            : (history.LastOrDefault(h => h.TimestampUtc < p.TimestampUtc), p);
        if (from is null) return (null, null);

        var seconds = (to.TimestampUtc - from.TimestampUtc).TotalSeconds;
        if (seconds <= 0) return (null, null);

        return (Geo.HaversineM(from.Lat, from.Lon, to.Lat, to.Lon) / seconds,
                (to.AltM - from.AltM) / seconds);
    }

    /// <summary>
    /// Returns the point with the maximum timestamp that does NOT exceed
    /// <paramref name="displayTime"/> (i.e. max t such that t ≤ displayTime).
    /// Returns null when no such point exists.
    /// </summary>
    public static InterpolatedPoint? ClosestWithoutExceeding(
        IReadOnlyList<InterpolatedPoint> pts,
        DateTime                         displayTime)
    {
        InterpolatedPoint? best = null;
        foreach (var p in pts)
        {
            if (p.TimestampUtc <= displayTime)
            {
                if (best is null || p.TimestampUtc > best.TimestampUtc)
                    best = p;
            }
        }
        return best;
    }

    /// <summary>
    /// Returns the first point strictly after <paramref name="afterTime"/>
    /// (i.e. min t such that t &gt; afterTime). Returns null when no such point.
    /// </summary>
    public static InterpolatedPoint? FirstAfter(
        IReadOnlyList<InterpolatedPoint> pts,
        DateTime                         afterTime)
    {
        InterpolatedPoint? best = null;
        foreach (var p in pts)
        {
            if (p.TimestampUtc > afterTime)
            {
                if (best is null || p.TimestampUtc < best.TimestampUtc)
                    best = p;
            }
        }
        return best;
    }

    private static TrajectoryPoint? RawClosestWithoutExceeding(
        IReadOnlyList<TrajectoryPoint> pts,
        DateTime                       displayTime)
    {
        TrajectoryPoint? best = null;
        foreach (var p in pts)
        {
            if (p.TimestampUtc <= displayTime)
            {
                if (best is null || p.TimestampUtc > best.TimestampUtc)
                    best = p;
            }
        }
        return best;
    }

    private static IReadOnlyList<InterpolatedPoint> BuildTrail(
        IReadOnlyList<InterpolatedPoint> pts,
        DateTime                         displayTime)
    {
        var trailStart = displayTime - TrailDuration;
        return pts
            .Where(p => p.TimestampUtc >= trailStart && p.TimestampUtc <= displayTime)
            .TakeLast(MaxTrailPoints)
            .ToList();
    }

    /// <summary>
    /// Computes the initial bearing (degrees, 0–360) from (lat1,lon1) to (lat2,lon2).
    /// Uses the standard spherical-trigonometry formula.
    /// </summary>
    public static double ComputeBearing(double lat1, double lon1, double lat2, double lon2)
    {
        var φ1 = lat1 * Math.PI / 180;
        var φ2 = lat2 * Math.PI / 180;
        var Δλ = (lon2 - lon1) * Math.PI / 180;

        var y = Math.Sin(Δλ) * Math.Cos(φ2);
        var x = Math.Cos(φ1) * Math.Sin(φ2) - Math.Sin(φ1) * Math.Cos(φ2) * Math.Cos(Δλ);

        var bearing = Math.Atan2(y, x) * 180 / Math.PI;
        return (bearing + 360) % 360;
    }

    /// <summary>
    /// Computes the UTC of the latest p0 across all entries in the current snapshot.
    /// Returns null when the snapshot has no entries.
    /// </summary>
    public DateTimeOffset? GetLatestPositionUtc()
    {
        var snap = _current;
        if (snap is null || snap.Entries.Count == 0) return null;
        var latest = snap.Entries.Values
            .Max(e => (DateTimeOffset?)new DateTimeOffset(e.Position.TimestampUtc, TimeSpan.Zero));
        return latest;
    }
}

// ─── Stats DTO ────────────────────────────────────────────────────────────────

/// <summary>Stats returned from the POST smooth-cache endpoint.</summary>
public sealed record Tier2ComputeStats(
    DateTimeOffset ComputedAtUtc,
    DateTimeOffset DisplayTimeUtc,
    int            DisplayLagSeconds,
    int            AircraftCount,
    int            TotalPointCount,
    long           ComputeMs,
    int            Tier1CacheSize,
    int            Tier1AircraftCount
);


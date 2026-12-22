using System.Collections.Concurrent;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Tier 1 Interpolated Cache.
///
/// Stores per-aircraft 4-second-stepped interpolated positions derived from
/// the Gaussian smoothed trajectory (falling back to raw-valid when
/// smoothed is unavailable).
///
/// This cache is the input for <see cref="Tier2SmoothCacheService"/>.
///
/// Population: <see cref="TrafficPollerService"/> calls
/// <see cref="Refresh"/> once per 15-second poll cycle after
/// <see cref="TrajectoryStoreService.Ingest"/> completes.
///
/// Thread-safety: the outer <see cref="ConcurrentDictionary{TKey,TValue}"/> is
/// safe for concurrent reads.  Per-aircraft arrays are replaced atomically via
/// immutable assignment — no partial-write race is possible.
/// </summary>
public sealed class Tier1InterpolatedCacheService
{
    /// <summary>
    /// How far back from now to interpolate per aircraft (covers 2× the 60 s
    /// display lag so there is always a bracket for the freeze line).
    /// </summary>
    public static readonly TimeSpan CacheWindow = TimeSpan.FromSeconds(180);

    /// <summary>Step granularity for interpolated points (must match frontend cadence).</summary>
    public static readonly TimeSpan StepSize = TimeSpan.FromSeconds(4);

    private readonly TrajectoryStoreService                    _store;
    private readonly TrajectoryInterpolationService            _interpolator;
    private readonly ILogger<Tier1InterpolatedCacheService>    _log;

    // Key = icao24 (lower-case). Value = immutable sorted array of 4 s points.
    private readonly ConcurrentDictionary<string, IReadOnlyList<InterpolatedPoint>> _cache
        = new(StringComparer.OrdinalIgnoreCase);

    // Stats
    private volatile int  _lastAircraftCount;
    private volatile int  _lastTotalPoints;
    private DateTime      _lastRefreshUtc = DateTime.MinValue;

    public Tier1InterpolatedCacheService(
        TrajectoryStoreService                 store,
        TrajectoryInterpolationService         interpolator,
        ILogger<Tier1InterpolatedCacheService> log)
    {
        _store        = store;
        _interpolator = interpolator;
        _log          = log;
    }

    // ─── Stats ────────────────────────────────────────────────────────────────

    public int      LastAircraftCount => _lastAircraftCount;
    public int      LastTotalPoints   => _lastTotalPoints;
    public DateTime LastRefreshUtc    => _lastRefreshUtc;

    // ─── Read ─────────────────────────────────────────────────────────────────

    /// <summary>
    /// Returns the cached 4 s interpolated points for <paramref name="icao24"/>,
    /// or an empty list when the aircraft is not yet cached.
    /// </summary>
    public IReadOnlyList<InterpolatedPoint> GetPoints(string icao24)
    {
        var key = icao24.Trim().ToLowerInvariant();
        return _cache.TryGetValue(key, out var pts) ? pts : [];
    }

    /// <summary>All ICAO24s currently in the Tier 1 cache.</summary>
    public IReadOnlyCollection<string> AllIcaos => (IReadOnlyCollection<string>)_cache.Keys;

    /// <summary>Snapshot of all cached entries (for Tier2 compute).</summary>
    public IReadOnlyDictionary<string, IReadOnlyList<InterpolatedPoint>> Snapshot()
        => new Dictionary<string, IReadOnlyList<InterpolatedPoint>>(_cache, StringComparer.OrdinalIgnoreCase);

    // ─── Write ────────────────────────────────────────────────────────────────

    /// <summary>
    /// Re-builds Tier 1 interpolated points for every aircraft currently in
    /// the trajectory store.  Called by <see cref="TrafficPollerService"/>
    /// immediately after each OpenSky ingest.
    ///
    /// For each aircraft:
    ///   • Uses SmoothedPoints when available (Gaussian).
    ///   • Falls back to ValidPoints (raw-valid, no pre-smoothing).
    ///   • Stamps every resulting <see cref="InterpolatedPoint"/> with
    ///     <see cref="PositionTier.Interpolated"/> so downstream consumers
    ///     can distinguish this from Tier 3 / direct smoothed data.
    ///
    /// Old entries for aircraft that have since left are NOT purged here;
    /// the TTL purge in TrajectoryStoreService handles that.  Tier1 entries
    /// for departed aircraft become stale but are simply ignored by Tier2.
    /// </summary>
    public void Refresh()
    {
        var nowUtc    = DateTime.UtcNow;
        var fromUtc   = nowUtc - CacheWindow;
        var allTracks = _store.GetAll();

        int aircraftCount = 0;
        int totalPoints   = 0;

        foreach (var kv in allTracks)
        {
            var icao24 = kv.Key;
            var traj   = kv.Value;

            IReadOnlyList<TrajectoryPoint> source;
            PositionTier tier;
            lock (traj)
            {
                (source, tier) = traj.Airborne(_store.Level);
            }

            if (source.Count == 0)
            {
                _cache.TryRemove(icao24, out _);
                continue;
            }

            var pts = _interpolator.Interpolate(source, fromUtc, nowUtc, StepSize, tier);

            // Nothing left to show: the aircraft landed or left the area.
            if (pts.Count == 0)
            {
                _cache.TryRemove(icao24, out _);
                continue;
            }

            _cache[icao24] = pts;
            aircraftCount++;
            totalPoints += pts.Count;
        }

        foreach (var icao24 in _cache.Keys)
            if (!allTracks.ContainsKey(icao24)) _cache.TryRemove(icao24, out _);

        _lastAircraftCount = aircraftCount;
        _lastTotalPoints   = totalPoints;
        _lastRefreshUtc    = nowUtc;

        _log.LogDebug(
            "[Tier1Cache] Refreshed: {Aircraft} aircraft, {Points} total 4-s points.",
            aircraftCount, totalPoints);
    }

    /// <summary>Removes all entries (e.g. on airport switch).</summary>
    public void Clear()
    {
        _cache.Clear();
        _log.LogInformation("[Tier1Cache] Cleared.");
    }
}



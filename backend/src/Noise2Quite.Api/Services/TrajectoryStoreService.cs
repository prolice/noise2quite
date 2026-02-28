using System.Collections.Concurrent;
using Microsoft.Extensions.Options;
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
public sealed class TrajectoryStoreService
{
    private readonly OutlierFilterService               _filter;
    private readonly TrajectoryStoreOptions             _opts;
    private readonly ILogger<TrajectoryStoreService>    _log;

    private readonly ConcurrentDictionary<string, AircraftTrajectory> _tracks
        = new(StringComparer.OrdinalIgnoreCase);

    // Background purge runs every minute
    private readonly Timer _purgeTimer;

    public TrajectoryStoreService(
        OutlierFilterService            filter,
        IOptions<TrajectoryStoreOptions> opts,
        ILogger<TrajectoryStoreService> log)
    {
        _filter = filter;
        _opts   = opts.Value;
        _log    = log;
        _purgeTimer = new Timer(_ => Purge(), null,
            TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(1));
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Ingest a new batch of aircraft states.
    /// Each aircraft is tagged as outlier-or-not; outlier points are stored but
    /// flagged so the interpolator can skip them.
    /// Returns the filtered (non-outlier, airborne) states for downstream noise computation.
    /// </summary>
    public IReadOnlyList<AircraftState> Ingest(
        IReadOnlyList<AircraftState> states,
        DateTime                     capturedAtUtc)
    {
        var validForNoise = new List<AircraftState>(states.Count);

        foreach (var ac in states)
        {
            if (ac.Latitude is null || ac.Longitude is null) continue;

            var trajectory = _tracks.GetOrAdd(ac.Icao24,
                key => new AircraftTrajectory(key, capturedAtUtc));

            lock (trajectory)
            {
                TrajectoryPoint? lastGoodPoint = trajectory.Points.Count > 0
                    ? trajectory.Points[^1]
                    : null;

                var isOutlier = _filter.IsOutlier(ac, lastGoodPoint);

                var point = new TrajectoryPoint(
                    TimestampUtc: capturedAtUtc,
                    Lat:          ac.Latitude.Value,
                    Lon:          ac.Longitude.Value,
                    AltM:         ac.BaroAltitude,
                    SpeedMs:      ac.Velocity,
                    TrackDeg:     ac.TrueTrack,
                    OnGround:     ac.OnGround,
                    IsOutlier:    isOutlier);

                trajectory.Points.Add(point);
                trajectory.LastSeenUtc = capturedAtUtc;

                // Trim to sliding window
                var cutoff = capturedAtUtc - TimeSpan.FromMinutes(_opts.WindowMinutes);
                while (trajectory.Points.Count > 0 && trajectory.Points[0].TimestampUtc < cutoff)
                    trajectory.Points.RemoveAt(0);
            }

            if (!ac.OnGround && !_filter.IsOutlier(ac,
                _tracks[ac.Icao24].Points.Count > 1
                    ? _tracks[ac.Icao24].Points[^2]
                    : null))
            {
                validForNoise.Add(ac);
            }
        }

        return validForNoise;
    }

    /// <summary>Returns the full trajectory for one aircraft, or null if unknown.</summary>
    public AircraftTrajectory? GetTrajectory(string icao24)
        => _tracks.TryGetValue(icao24.Trim().ToLowerInvariant(), out var t) ? t : null;

    /// <summary>Read-only snapshot of all active trajectories.</summary>
    public IReadOnlyDictionary<string, AircraftTrajectory> GetAll()
        => _tracks;

    /// <summary>
    /// Returns only non-outlier points for <paramref name="icao24"/>,
    /// suitable for interpolation.
    /// </summary>
    public IReadOnlyList<TrajectoryPoint> GetValidPoints(string icao24)
    {
        if (!_tracks.TryGetValue(icao24.Trim().ToLowerInvariant(), out var t))
            return [];

        lock (t)
        {
            return t.Points.Where(p => !p.IsOutlier).ToList();
        }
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



using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Rebuilds everything the map shows, once for all visitors: the tracks around the display
/// time, then the noise computed from them. Browsers read the result with <c>GET /api/live</c>.
/// </summary>
public sealed class LiveSnapshotService
{
    private readonly Tier1InterpolatedCacheService _tier1;
    private readonly Tier2SmoothCacheService       _tier2;
    private readonly LiveNoiseService              _noise;
    private readonly TrajectoryStoreService        _store;
    private readonly IRawPresenceService           _presence;
    private readonly TrafficKindService            _kinds;
    private readonly TrafficSourceService          _source;
    private readonly int                           _delaySeconds;
    private readonly ILogger<LiveSnapshotService>  _log;
    private readonly object _gate = new();
    private volatile LiveView? _current;

    public LiveSnapshotService(
        Tier1InterpolatedCacheService  tier1,
        Tier2SmoothCacheService        tier2,
        LiveNoiseService               noise,
        TrajectoryStoreService         store,
        IRawPresenceService            presence,
        TrafficKindService             kinds,
        TrafficSourceService           source,
        IOptions<TrafficPollerOptions> opts,
        ILogger<LiveSnapshotService>   log)
    {
        _tier1        = tier1;
        _tier2        = tier2;
        _noise        = noise;
        _store        = store;
        _presence     = presence;
        _kinds        = kinds;
        _source       = source;
        _delaySeconds = (int)opts.Value.DisplayDelay.TotalSeconds;
        _log          = log;
    }

    /// <summary>Result of the last refresh, null before the first one.</summary>
    public LiveView? Current => _current;

    /// <summary>
    /// Called after every poll, even a failed one (aircraft we no longer hear from must leave
    /// the map), and when the points, the airport or the track level change.
    /// </summary>
    public void Refresh()
    {
        lock (_gate)
        {
            Try("tracks", () => { _tier1.Refresh(); _tier2.Compute(_delaySeconds); });
            Try("noise",  () => _noise.Refresh(DateTime.UtcNow));
            Try("view",   () => _current = Build() ?? _current);
        }
    }

    /// <summary>One part failing must not freeze the others.</summary>
    private void Try(string what, Action refresh)
    {
        try { refresh(); }
        catch (Exception ex) { _log.LogError(ex, "[LiveSnapshot] Refresh of the {What} failed.", what); }
    }

    private LiveView? Build()
    {
        if (_tier2.GetCurrentSnapshot() is not { } snapshot) return null;

        var aircraft = snapshot.Entries.Values.Select(ToAircraft).ToList();
        var now      = DateTimeOffset.UtcNow;
        return new LiveView(
            // Always different from the previous one, also after a restart.
            Version:              Math.Max(now.ToUnixTimeMilliseconds(), (_current?.Version ?? 0) + 1),
            DisplayTimeUtc:       snapshot.DisplayTimeUtc,
            DisplayLagSeconds:    snapshot.DisplayLagSeconds,
            AircraftCount:        aircraft.Count,
            Aircraft:             aircraft,
            Noise:                NoiseTimeline.From(_noise.Timeline),
            RateLimitedUntilUtc:  _source.UnavailableUntilUtc,
            CacheComputedAtUtc:   snapshot.ComputedAtUtc,
            ServerNowUtc:         now,
            SmoothLatestPointUtc: _tier2.GetLatestPositionUtc(),
            InterpCount:          _tier1.LastAircraftCount,
            RawCount:             _store.GetAll().Count,
            Level:                _store.Level);
    }

    private LiveAircraft ToAircraft(Tier2Entry e) => new(
        Icao24:           e.Icao24,
        Callsign:         _presence.GetCallsign(e.Icao24),
        Kind:             _kinds.Of(e.Icao24, e.OnGround),
        Type:             _kinds.TypeOf(e.Icao24),
        Lat:              e.Position.Lat,
        Lon:              e.Position.Lon,
        Altitude:         e.Position.AltM,
        Heading:          e.Position.HeadingDeg,
        Velocity:         e.SpeedMps,
        VerticalRate:     e.VerticalRateMps,
        OnGround:         e.OnGround,
        Timestamp:        new DateTimeOffset(e.Position.TimestampUtc, TimeSpan.Zero),
        TierUsed:         e.TierUsed.ToString(),
        Trail:            e.Trail.Select(ToTrackPoint).ToArray(),
        NextPointUtc:     e.NextPoint is null ? null : new DateTimeOffset(e.NextPoint.TimestampUtc, TimeSpan.Zero),
        ForwardTrail:     (e.ForwardTrail ?? []).Select(ToTrackPoint).ToArray());

    private static LiveTrackPoint ToTrackPoint(InterpolatedPoint p)
    {
        // Between smoothed or filtered positions, speed and heading follow from the track itself.
        var sample = p.Tier == PositionTier.Raw;
        return new LiveTrackPoint(
            new DateTimeOffset(p.TimestampUtc, TimeSpan.Zero), p.Lat, p.Lon, p.AltM,
            sample ? p.HeadingDeg : null, sample ? p.SpeedMs : null, sample ? p.VerticalRateMs : null, p.OnGround);
    }
}

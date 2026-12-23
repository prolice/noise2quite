using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Rebuilds everything the map shows, once for all visitors: the tracks around the display
/// time, then the noise computed from them.
/// </summary>
public sealed class LiveSnapshotService
{
    private readonly Tier1InterpolatedCacheService _tier1;
    private readonly Tier2SmoothCacheService       _tier2;
    private readonly LiveNoiseService              _noise;
    private readonly int                           _delaySeconds;
    private readonly ILogger<LiveSnapshotService>  _log;
    private readonly object _gate = new();

    public LiveSnapshotService(
        Tier1InterpolatedCacheService  tier1,
        Tier2SmoothCacheService        tier2,
        LiveNoiseService               noise,
        IOptions<TrafficPollerOptions> opts,
        ILogger<LiveSnapshotService>   log)
    {
        _tier1        = tier1;
        _tier2        = tier2;
        _noise        = noise;
        _delaySeconds = (int)opts.Value.DisplayDelay.TotalSeconds;
        _log          = log;
    }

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
        }
    }

    /// <summary>One part failing must not freeze the other.</summary>
    private void Try(string what, Action refresh)
    {
        try { refresh(); }
        catch (Exception ex) { _log.LogError(ex, "[LiveSnapshot] Refresh of the {What} failed.", what); }
    }
}

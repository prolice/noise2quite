using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Positions of the aircraft: from OpenSky, or from adsb.lol when OpenSky does not answer or has
/// no credits left. Both see the same aircraft; adsb.lol accepts far fewer requests a day.
/// </summary>
public sealed class TrafficSourceService(
    OpenSkyService openSky, AdsbLolService adsbLol, ILogger<TrafficSourceService> log)
{
    public const string OpenSky = "OpenSky", AdsbLol = "adsb.lol";

    private static readonly TimeSpan MaxPause = TimeSpan.FromMinutes(10);

    private int      _failures;
    private DateTime _openSkyAgainUtc;
    private volatile LastPollDetails? _lastPoll;
    private long _totalPolls;

    /// <summary>The last successful poll. Null before the first one.</summary>
    public LastPollDetails? LastPoll => _lastPoll;

    public long TotalPollCount => Interlocked.Read(ref _totalPolls);

    /// <summary>When traffic can come back. Null while a source still accepts requests.</summary>
    public DateTimeOffset? UnavailableUntilUtc
        => !openSky.StatesQuota.IsLimited || adsbLol.IsAvailable ? null
         : adsbLol.Quota.IsLimited && adsbLol.Quota.RetryAfterUtc < openSky.StatesQuota.RetryAfterUtc
             ? adsbLol.Quota.RetryAfterUtc : openSky.StatesQuota.RetryAfterUtc;

    /// <summary>Aircraft inside the box, or null when no source answers.</summary>
    public async Task<IReadOnlyList<AircraftState>?> GetStatesAsync(
        double lamin, double lomin, double lamax, double lomax, CancellationToken ct = default)
    {
        // After a failure OpenSky is left alone for longer and longer, as long as the other one answers.
        var paused   = DateTime.UtcNow < _openSkyAgainUtc;
        var source   = OpenSky;
        var aircraft = paused ? null : await AskOpenSky();
        if (aircraft is null)
        {
            source   = AdsbLol;
            aircraft = await adsbLol.GetStatesAsync(lamin, lomin, lamax, lomax, ct);
        }
        if (aircraft is null && paused)
        {
            source   = OpenSky;
            aircraft = await AskOpenSky();
        }
        if (aircraft is null) return null;

        if (_lastPoll?.Source != source) log.LogInformation("[Traffic] Positions now come from {Source}.", source);
        _lastPoll = new LastPollDetails(DateTime.UtcNow, source, aircraft.Count, lamin, lomin, lamax, lomax);
        Interlocked.Increment(ref _totalPolls);
        return aircraft;

        async Task<IReadOnlyList<AircraftState>?> AskOpenSky()
        {
            if (openSky.StatesQuota.IsLimited) return null;
            var states = await openSky.GetStatesAsync(lamin, lomin, lamax, lomax, ct);
            _failures = states is null ? _failures + 1 : 0;
            _openSkyAgainUtc = states is null ? DateTime.UtcNow + Pause(_failures) : default;
            return states;
        }
    }

    /// <summary>30 s, 1 min, 2 min… up to 10 min.</summary>
    public static TimeSpan Pause(int failures)
        => TimeSpan.FromSeconds(Math.Min(MaxPause.TotalSeconds, 30 * Math.Pow(2, Math.Min(failures, 10) - 1)));

    /// <summary>Completes the last poll with what the filters kept.</summary>
    public void RecordValidCounts(int validAirborne, int outliers)
    {
        if (_lastPoll is { } last)
            _lastPoll = last with { ValidAirborneCount = validAirborne, OutlierCount = outliers };
    }
}

/// <summary>Snapshot of one successful poll, shown by /api/traffic/stats.</summary>
public sealed record LastPollDetails(
    DateTime PollUtc,
    string   Source,
    int      RawAircraftCount,
    double   Lamin, double Lomin, double Lamax, double Lomax)
{
    /// <summary>-1 until the filters have run.</summary>
    public int ValidAirborneCount { get; init; } = -1;
    public int OutlierCount       { get; init; } = -1;
}

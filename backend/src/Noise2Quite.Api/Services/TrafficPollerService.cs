using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
namespace Noise2Quite.Api.Services;
public sealed class TrafficPollerService : BackgroundService
{
    private readonly TrafficSourceService             _source;
    private readonly TrafficBufferService             _buffer;
    private readonly AirportSwitchService             _airportSwitch;
    private readonly TrajectoryStoreService           _trajectoryStore;
    private readonly AltitudeService                  _altitudes;
    private readonly RawPresenceService               _rawPresence;
    private readonly LiveSnapshotService              _live;
    private readonly AircraftTypeFinder               _types;
    private readonly TrafficPollerOptions             _opts;
    private readonly ILogger<TrafficPollerService>    _log;
    // Minimum 15 s allowed (configurable); honours OpenSky quota when set ≥ 15 s
    private readonly TimeSpan _pollInterval;
    public TrafficPollerService(
        TrafficSourceService              source,
        TrafficBufferService              buffer,
        AirportSwitchService              airportSwitch,
        TrajectoryStoreService            trajectoryStore,
        AltitudeService                   altitudes,
        RawPresenceService                rawPresence,
        LiveSnapshotService               live,
        AircraftTypeFinder                types,
        IOptions<TrafficPollerOptions>    opts,
        ILogger<TrafficPollerService>     log)
    {
        _source          = source;
        _buffer          = buffer;
        _airportSwitch   = airportSwitch;
        _trajectoryStore = trajectoryStore;
        _altitudes       = altitudes;
        _rawPresence     = rawPresence;
        _live            = live;
        _types           = types;
        _opts            = opts.Value;
        _log             = log;
        // Enforce 15-second minimum to respect OpenSky quota
        _pollInterval = TimeSpan.FromSeconds(Math.Max(15, _opts.PollIntervalSeconds));
    }
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var init = _airportSwitch.Current;
        _log.LogInformation(
            "[TrafficPoller] Started. Active airport: {Icao} ({Lat},{Lon}), " +
            "Radius: {RadiusKm} km, Interval: {Interval}s.",
            init.Icao, init.Lat, init.Lon, init.RadiusKm, _pollInterval.TotalSeconds);
        await Task.Delay(TimeSpan.FromSeconds(2), stoppingToken);
        while (!stoppingToken.IsCancellationRequested)
        {
            // Read bbox from the active airport — changes when the user switches airports
            var airport = _airportSwitch.Current;
            var sw = System.Diagnostics.Stopwatch.StartNew();
            try
            {
                var states = await _source.GetStatesAsync(
                    airport.Lamin, airport.Lomin, airport.Lamax, airport.Lomax, stoppingToken);
                if (states is not null)
                {
                    var capturedAt = DateTime.UtcNow;
                    var aircraft   = _altitudes.ToSeaLevel(states, capturedAt);

                    // 1. Feed trajectory store (outlier-filters internally, returns valid airborne states)
                    var validAirborne = _trajectoryStore.Ingest(aircraft, capturedAt);

                    // Complete the stats with valid/outlier breakdown
                    var outliers = aircraft.Count(a => !a.OnGround) - validAirborne.Count;
                    _source.RecordValidCounts(validAirborne.Count, Math.Max(0, outliers));

                    // 2. Store full raw snapshot in delayed-traffic ring buffer (for 30s delay view)
                    var snapshot = new AircraftSnapshot(
                        CapturedAtUtc: capturedAt,
                        Aircraft:      aircraft);
                    _buffer.Push(snapshot);

                    // 3. Update raw-presence set so the smoothed sampler can gate
                    //    its output: only aircraft currently visible in the raw feed
                    //    are eligible for smoothed traffic responses.
                    //    Also caches callsigns for use in smoothed traffic items.
                    _rawPresence.UpdatePresence(aircraft);

                    // 4. Types missing from the registry. Not awaited: the map shows these
                    //    aircraft later than the answer comes.
                    _ = FindTypesAsync(aircraft, stoppingToken);

                    _log.LogInformation(
                        "[TrafficPoller] Snapshot stored – {Total} aircraft ({Valid} valid airborne, {Outliers} outliers), buffer depth: {Depth}.",
                        aircraft.Count, validAirborne.Count, Math.Max(0, outliers), _buffer.Count);
                }
                else
                {
                    _log.LogWarning("[TrafficPoller] No source answered.");
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception ex) { _log.LogError(ex, "[TrafficPoller] Poll error – will retry."); }

            _live.Refresh();   // also when the poll failed
            var remaining = _pollInterval - sw.Elapsed;
            if (remaining > TimeSpan.Zero)
                await Task.Delay(remaining, stoppingToken);
        }
        _log.LogInformation("[TrafficPoller] Stopped.");
    }

    private async Task FindTypesAsync(IReadOnlyList<AircraftState> aircraft, CancellationToken ct)
    {
        try { await _types.FindAsync(aircraft, DateTime.UtcNow, ct); }
        catch (OperationCanceledException) { }
        catch (Exception ex) { _log.LogError(ex, "[TrafficPoller] Aircraft types not completed."); }
    }
}

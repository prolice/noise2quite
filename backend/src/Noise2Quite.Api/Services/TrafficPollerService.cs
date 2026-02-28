using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
namespace Noise2Quite.Api.Services;
public sealed class TrafficPollerService : BackgroundService
{
    private readonly OpenSkyService                _openSky;
    private readonly TrafficBufferService          _buffer;
    private readonly VirtualNoiseComputerService   _noiseComputer;
    private readonly AirportSwitchService          _airportSwitch;
    private readonly TrajectoryStoreService        _trajectoryStore;
    private readonly TrafficPollerOptions          _opts;
    private readonly ILogger<TrafficPollerService> _log;
    // Minimum 30 s to respect OpenSky quota (≈ 2 880 calls/day at 30 s)
    private readonly TimeSpan _pollInterval;
    public TrafficPollerService(
        OpenSkyService                 openSky,
        TrafficBufferService           buffer,
        VirtualNoiseComputerService    noiseComputer,
        AirportSwitchService           airportSwitch,
        TrajectoryStoreService         trajectoryStore,
        IOptions<TrafficPollerOptions> opts,
        ILogger<TrafficPollerService>  log)
    {
        _openSky         = openSky;
        _buffer          = buffer;
        _noiseComputer   = noiseComputer;
        _airportSwitch   = airportSwitch;
        _trajectoryStore = trajectoryStore;
        _opts            = opts.Value;
        _log             = log;
        // Enforce 30-second minimum to respect OpenSky quota
        _pollInterval = TimeSpan.FromSeconds(Math.Max(30, _opts.PollIntervalSeconds));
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
                var response = await _openSky.GetStatesAsync(
                    airport.Lamin, airport.Lomin, airport.Lamax, airport.Lomax, stoppingToken);
                if (response is not null)
                {
                    var capturedAt = DateTime.UtcNow;

                    // 1. Feed trajectory store (outlier-filters internally, returns valid airborne states)
                    var validAirborne = _trajectoryStore.Ingest(response.Aircraft, capturedAt);

                    // Enrich OpenSky stats with valid/outlier breakdown
                    var outliers = response.Aircraft.Count(a => !a.OnGround) - validAirborne.Count;
                    _openSky.RecordValidCounts(validAirborne.Count, Math.Max(0, outliers));

                    // 2. Store full raw snapshot in delayed-traffic ring buffer (for 30s delay view)
                    var snapshot = new AircraftSnapshot(
                        CapturedAtUtc: capturedAt,
                        Aircraft:      response.Aircraft);
                    _buffer.Push(snapshot);

                    // 3. Compute energetic noise only from valid, airborne aircraft
                    var noiseSnapshot = new AircraftSnapshot(
                        CapturedAtUtc: capturedAt,
                        Aircraft:      validAirborne);
                    _noiseComputer.ComputeAndStore(noiseSnapshot);

                    _log.LogInformation(
                        "[TrafficPoller] Snapshot stored – {Total} aircraft ({Valid} valid airborne, {Outliers} outliers), buffer depth: {Depth}.",
                        response.Aircraft.Count, validAirborne.Count, Math.Max(0, outliers), _buffer.Count);
                }
                else
                {
                    _log.LogWarning("[TrafficPoller] OpenSky returned null – skipping.");
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception ex) { _log.LogError(ex, "[TrafficPoller] Poll error – will retry."); }
            var remaining = _pollInterval - sw.Elapsed;
            if (remaining > TimeSpan.Zero)
                await Task.Delay(remaining, stoppingToken);
        }
        _log.LogInformation("[TrafficPoller] Stopped.");
    }
}

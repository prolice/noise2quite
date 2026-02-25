using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
namespace Noise2Quite.Api.Services;
public sealed class TrafficPollerService : BackgroundService
{
    private readonly OpenSkyService                _openSky;
    private readonly TrafficBufferService          _buffer;
    private readonly VirtualNoiseComputerService   _noiseComputer;
    private readonly AirportSwitchService          _airportSwitch;
    private readonly TrafficPollerOptions          _opts;
    private readonly ILogger<TrafficPollerService> _log;
    private readonly TimeSpan _pollInterval;
    public TrafficPollerService(
        OpenSkyService                 openSky,
        TrafficBufferService           buffer,
        VirtualNoiseComputerService    noiseComputer,
        AirportSwitchService           airportSwitch,
        IOptions<TrafficPollerOptions> opts,
        ILogger<TrafficPollerService>  log)
    {
        _openSky       = openSky;
        _buffer        = buffer;
        _noiseComputer = noiseComputer;
        _airportSwitch = airportSwitch;
        _opts          = opts.Value;
        _log           = log;
        _pollInterval  = TimeSpan.FromSeconds(Math.Max(5, _opts.PollIntervalSeconds));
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
                    var snapshot = new AircraftSnapshot(
                        CapturedAtUtc: DateTime.UtcNow,
                        Aircraft:      response.Aircraft);
                    // 1. Store in delayed-traffic ring buffer
                    _buffer.Push(snapshot);
                    // 2. Compute energetic noise at every virtual noise point
                    //    Pure CPU, no I/O – typically < 5 ms for ~20 points × ~30 aircraft
                    _noiseComputer.ComputeAndStore(snapshot);
                    _log.LogInformation(
                        "[TrafficPoller] Snapshot stored – {Count} aircraft, buffer depth: {Depth}.",
                        snapshot.Aircraft.Count, _buffer.Count);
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

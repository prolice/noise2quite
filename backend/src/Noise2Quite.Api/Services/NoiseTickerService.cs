using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// 1-second background ticker:
///
///   Every second:
///     1. Reads the latest raw ADS-B snapshot from <see cref="TrafficBufferService"/>.
///     2. Dead-reckons every airborne aircraft forward by (utcNow − capturedAt) seconds.
///     3. Calls <see cref="VirtualNoiseComputerService.ComputeAll"/> — parallelised,
///        CPU-heavy, returns a compact <see cref="PointNoiseLiveItem"/> list.
///     4. Wraps the result into a <see cref="NoiseFrame"/> and calls
///        <see cref="NoiseHistoryService.PushFrame"/> — one call, one lock acquisition.
///
/// Dead-reckoning formula (flat-earth approximation, accurate to ≪ 1 m / 15 s):
///   dist  = velocity_m_s × Δt
///   Δlat  = dist × cos(track_rad) / R  × (180/π)
///   Δlon  = dist × sin(track_rad) / (R × cos(lat_rad)) × (180/π)
///
/// Storage cadence:
///   1 Hz × 19 points × 86 400 s = 1 638 400 observations/day.
///   At ~80 bytes/observation (no contributions) ≈ 130 MB — well within budget.
///   The 24 h retention purge in <see cref="NoiseHistoryService"/> keeps it bounded.
/// </summary>
public sealed class NoiseTickerService : BackgroundService
{
    private const double EarthRadius_m = 6_371_000.0;

    // Maximum age of an ADS-B snapshot before dead-reckoning quality degrades.
    private const double MaxSnapshotAge_s = 60.0;

    // How long to wait before the first tick so the traffic poller has time
    // to fetch and store an initial snapshot.
    private static readonly TimeSpan InitialDelay = TimeSpan.FromSeconds(3);

    private readonly TrafficBufferService          _buffer;
    private readonly VirtualNoiseComputerService   _computer;
    private readonly NoiseHistoryService           _history;
    private readonly ILogger<NoiseTickerService>   _log;

    public NoiseTickerService(
        TrafficBufferService        buffer,
        VirtualNoiseComputerService computer,
        NoiseHistoryService         history,
        ILogger<NoiseTickerService> log)
    {
        _buffer   = buffer;
        _computer = computer;
        _history  = history;
        _log      = log;
    }

    // ── BackgroundService entry point ─────────────────────────────────────────

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _log.LogInformation("[NoiseTicker] Started – computing noise every 1 s.");

        // Stagger behind the poller so the first snapshot is available.
        await Task.Delay(InitialDelay, stoppingToken).ConfigureAwait(false);

        while (!stoppingToken.IsCancellationRequested)
        {
            var tickStart = DateTime.UtcNow;

            try
            {
                Tick(tickStart);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;   // clean shutdown
            }
            catch (Exception ex)
            {
                _log.LogError(ex, "[NoiseTicker] Unhandled error — will retry next tick.");
            }

            // Precise 1-second cadence: sleep for the remainder of the window.
            var elapsed   = DateTime.UtcNow - tickStart;
            var remaining = TimeSpan.FromSeconds(1) - elapsed;
            if (remaining > TimeSpan.Zero)
                await Task.Delay(remaining, stoppingToken).ConfigureAwait(false);
        }

        _log.LogInformation("[NoiseTicker] Stopped.");
    }

    // ── Core tick ─────────────────────────────────────────────────────────────

    private void Tick(DateTime utcNow)
    {
        // Get the freshest raw snapshot (not the delayed window — we want real positions).
        var snapshot = _buffer.GetLatestSnapshot();
        if (snapshot is null || snapshot.Aircraft.Count == 0) return;

        var ageSeconds = (utcNow - snapshot.CapturedAtUtc).TotalSeconds;
        if (ageSeconds > MaxSnapshotAge_s)
        {
            _log.LogDebug("[NoiseTicker] Snapshot too old ({Age:F0} s) — skipping tick.", ageSeconds);
            return;
        }

        // Step 1 — Dead-reckon all airborne aircraft to utcNow.
        var deadReckoned = DeadReckon(snapshot.Aircraft, ageSeconds);

        // Step 2 — Compute Lp at every point in parallel (CPU work, no I/O).
        var items = _computer.ComputeAll(utcNow, deadReckoned);

        // Step 3 — Single PushFrame call: atomic live-slot update + one-lock history write.
        _history.PushFrame(new NoiseFrame
        {
            CapturedAtUtc = utcNow,
            Items         = items,
        });

        _log.LogTrace(
            "[NoiseTicker] {Time:HH:mm:ss} — {N} aircraft (age {Age:F1} s), {P} points.",
            utcNow, deadReckoned.Count, ageSeconds, items.Count);
    }

    // ── Dead-reckoning ────────────────────────────────────────────────────────

    /// <summary>
    /// Projects each airborne aircraft forward by <paramref name="elapsedSeconds"/>
    /// using its last known velocity and track.
    /// Ground-state aircraft (OnGround = true or speed &lt; 1 m/s) are
    /// returned unchanged — dead-reckoning parked/taxiing aircraft is meaningless.
    /// </summary>
    private static List<AircraftState> DeadReckon(
        IReadOnlyList<AircraftState> aircraft,
        double elapsedSeconds)
    {
        var result = new List<AircraftState>(aircraft.Count);

        foreach (var ac in aircraft)
        {
            if (ac.Latitude is null || ac.Longitude is null || ac.OnGround || (ac.Velocity ?? 0) < 1.0)
            {
                result.Add(ac);
                continue;
            }

            var lat      = ac.Latitude.Value;
            var lon      = ac.Longitude.Value;
            var trackRad = (ac.TrueTrack ?? 0.0) * (Math.PI / 180.0);
            var dist_m   = (ac.Velocity ?? 0.0) * elapsedSeconds;
            var latRad   = lat * (Math.PI / 180.0);

            var dLat = dist_m * Math.Cos(trackRad) / EarthRadius_m * (180.0 / Math.PI);
            var dLon = dist_m * Math.Sin(trackRad)
                     / (EarthRadius_m * Math.Cos(latRad))
                     * (180.0 / Math.PI);

            var newLat = Math.Clamp(lat + dLat, -90.0,  90.0);
            var newLon = lon + dLon;
            while (newLon >  180.0) newLon -= 360.0;
            while (newLon < -180.0) newLon += 360.0;

            result.Add(ac with { Latitude = newLat, Longitude = newLon });
        }

        return result;
    }
}


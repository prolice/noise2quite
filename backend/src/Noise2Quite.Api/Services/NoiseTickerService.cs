using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// 1-second background ticker — computes noise from the DELAYED snapshot.
///
/// DESIGN PRINCIPLE: single source of truth
/// ════════════════════════════════════════
/// The frontend shows aircraft positions from the DELAYED ring-buffer
/// (GET /api/traffic/delayed, ≥ DelaySeconds behind real-time).
/// The VNP noise value MUST be computed from the SAME positions the user sees.
///
/// Therefore this ticker reads the snapshot that corresponds to the display delay
/// using <see cref="TrafficBufferService.GetSnapshotForDelayedView"/> — identical
/// to what the delayed-traffic endpoint returns — and passes those positions
/// directly to <see cref="VirtualNoiseComputerService.ComputeAll"/>.
///
/// No dead-reckoning forward in time.  The delayed snapshot positions are the
/// display truth.  Any position adjustment (e.g., smoothing) is handled by the
/// frontend interpolation layer.
///
/// Storage cadence:
///   1 Hz × N points × 86 400 s.  The 24 h retention purge keeps memory bounded.
/// </summary>
public sealed class NoiseTickerService : BackgroundService
{
    // How long to wait before the first tick so the traffic poller has time
    // to fetch and store an initial snapshot (and the buffer to warm up).
    private static readonly TimeSpan InitialDelay = TimeSpan.FromSeconds(65);

    private readonly TrafficBufferService          _buffer;
    private readonly VirtualNoiseComputerService   _computer;
    private readonly NoiseHistoryService           _history;
    private readonly TimeSpan                      _delay;
    private readonly ILogger<NoiseTickerService>   _log;

    public NoiseTickerService(
        TrafficBufferService               buffer,
        VirtualNoiseComputerService        computer,
        NoiseHistoryService                history,
        IOptions<TrafficPollerOptions>     opts,
        ILogger<NoiseTickerService>        log)
    {
        _buffer   = buffer;
        _computer = computer;
        _history  = history;
        _log      = log;
        // Use the same delay as the traffic endpoint so positions are identical
        // to what the frontend receives from GET /api/traffic/delayed.
        _delay = TimeSpan.FromSeconds(Math.Max(60, opts.Value.DelaySeconds));
    }

    // ── BackgroundService entry point ─────────────────────────────────────────

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _log.LogInformation(
            "[NoiseTicker] Started – computing noise every 1 s from DELAYED snapshot (delay={Delay}s).",
            _delay.TotalSeconds);

        // Wait for the buffer to warm up: needs at least one snapshot older than _delay.
        await Task.Delay(InitialDelay, stoppingToken).ConfigureAwait(false);

        while (!stoppingToken.IsCancellationRequested)
        {
            var tickStart = DateTime.UtcNow;

            try
            {
                await TickAsync(tickStart, stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                _log.LogError(ex, "[NoiseTicker] Unhandled error — will retry next tick.");
            }

            // Precise 1-second cadence.
            var elapsed   = DateTime.UtcNow - tickStart;
            var remaining = TimeSpan.FromSeconds(1) - elapsed;
            if (remaining > TimeSpan.Zero)
                await Task.Delay(remaining, stoppingToken).ConfigureAwait(false);
        }

        _log.LogInformation("[NoiseTicker] Stopped.");
    }

    // ── Core tick ─────────────────────────────────────────────────────────────

    private async Task TickAsync(DateTime utcNow, CancellationToken ct)
    {
        // ── Source of truth: the SAME delayed snapshot served to the frontend ──
        // GetSnapshotForDelayedView returns the most-recent snapshot whose
        // CapturedAtUtc ≤ (utcNow − _delay).  This is identical to what
        // GET /api/traffic/delayed returns, so the map and noise are always in sync.
        var snapshot = _buffer.GetSnapshotForDelayedView(utcNow, _delay);

        if (snapshot is null)
        {
            _log.LogDebug("[NoiseTicker] Delayed buffer not yet warm — skipping tick.");
            return;
        }

        if (snapshot.Aircraft.Count == 0) return;

        // ── No dead-reckoning — use the snapshot positions as-is ──────────────
        // The frontend shows these exact positions (with smooth interpolation
        // between successive snapshots, but no forward time-offset).
        // Computing noise from the same raw positions guarantees the VNP value
        // corresponds to what is visually displayed on the map.
        var items = await _computer.ComputeAllAsync(utcNow, snapshot.Aircraft, ct)
            .ConfigureAwait(false);

        _history.PushFrame(new NoiseFrame
        {
            CapturedAtUtc = utcNow,
            Items         = items,
        });

        _log.LogTrace(
            "[NoiseTicker] {Time:HH:mm:ss} — {N} aircraft (snapshot age={Age:F0} s), {P} points.",
            utcNow,
            snapshot.Aircraft.Count,
            (utcNow - snapshot.CapturedAtUtc).TotalSeconds,
            items.Count);
    }
}


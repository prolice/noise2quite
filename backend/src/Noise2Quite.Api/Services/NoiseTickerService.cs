using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// 1-second background ticker — computes noise at the display time.
///
/// The map shows traffic with a delay (≥ DelaySeconds behind real time). The noise is
/// computed for that same instant, so both stay in step.
///
/// Positions come from <see cref="NoiseTrafficSampler"/>, which interpolates between the
/// OpenSky samples on both sides of the display time. A position held for 30 s would
/// miss most of a departure, which crosses a station's radius in less than that.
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
    private readonly NoiseTrafficSampler           _sampler;
    private readonly NoiseHistoryService           _history;
    private readonly TimeSpan                      _delay;
    private readonly ILogger<NoiseTickerService>   _log;

    public NoiseTickerService(
        TrafficBufferService               buffer,
        VirtualNoiseComputerService        computer,
        NoiseTrafficSampler                sampler,
        NoiseHistoryService                history,
        IOptions<TrafficPollerOptions>     opts,
        ILogger<NoiseTickerService>        log)
    {
        _buffer   = buffer;
        _computer = computer;
        _sampler  = sampler;
        _history  = history;
        _log      = log;
        // Use the same delay as the traffic endpoint so positions are identical
        // to what the frontend receives from GET /api/traffic/delayed.
        _delay = opts.Value.DisplayDelay;
    }

    // ── BackgroundService entry point ─────────────────────────────────────────

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _log.LogInformation(
            "[NoiseTicker] Started – computing noise every 1 s from interpolated positions (delay={Delay}s).",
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
        // Without a snapshot this old, there is nothing on the map either.
        var snapshot = _buffer.GetSnapshotForDelayedView(utcNow, _delay);

        if (snapshot is null)
        {
            // No data is not silence: nothing goes in the history, and no value is live.
            _history.ClearLive();
            _log.LogDebug("[NoiseTicker] No recent traffic data — skipping tick.");
            return;
        }

        // Dated from when the aircraft were there, not from when it is computed.
        var displayUtc = utcNow - _delay;
        var aircraft   = _sampler.At(displayUtc);   // may be empty: background level

        var items = await _computer.ComputeAllAsync(displayUtc, aircraft, ct)
            .ConfigureAwait(false);

        _history.PushFrame(new NoiseFrame
        {
            CapturedAtUtc = displayUtc,
            Items         = items,
        });

        _log.LogTrace(
            "[NoiseTicker] {Time:HH:mm:ss} — {N} aircraft (snapshot age={Age:F0} s), {P} points.",
            utcNow,
            aircraft.Count,
            (utcNow - snapshot.CapturedAtUtc).TotalSeconds,
            items.Count);
    }
}


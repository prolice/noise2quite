using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Computes the noise of every second once per OpenSky poll, for everybody.
///
/// The map shows traffic with a delay (<see cref="TrafficPollerOptions.DisplayDelay"/>), so
/// when a poll arrives, the seconds still to be shown are already known:
///   • those older than the delay are final and go to the history, each exactly once;
///   • the following ones, up to now, are the live timeline. The next poll computes them
///     again with more samples, like the tracks on the map.
///
/// Positions come from <see cref="NoiseTrafficSampler"/>, which interpolates between the
/// samples: an aircraft crosses a station's radius in less time than two polls.
/// </summary>
public sealed class LiveNoiseService
{
    private static readonly TimeSpan OneSecond = TimeSpan.FromSeconds(1);

    /// <summary>After a longer stall, the seconds missed are left out of the history.</summary>
    private static readonly TimeSpan MaxCatchUp = TimeSpan.FromMinutes(2);

    private readonly TrafficBufferService        _buffer;
    private readonly NoiseTrafficSampler         _sampler;
    private readonly VirtualNoiseComputerService _computer;
    private readonly NoiseHistoryService         _history;
    private readonly TimeSpan                    _delay;
    private readonly ILogger<LiveNoiseService>   _log;

    private readonly object _gate = new();
    private DateTime _recordedUtc = DateTime.MinValue;
    private volatile IReadOnlyList<NoiseFrame> _timeline = [];

    public LiveNoiseService(
        TrafficBufferService           buffer,
        NoiseTrafficSampler            sampler,
        VirtualNoiseComputerService    computer,
        NoiseHistoryService            history,
        IOptions<TrafficPollerOptions> opts,
        ILogger<LiveNoiseService>      log)
    {
        _buffer   = buffer;
        _sampler  = sampler;
        _computer = computer;
        _history  = history;
        _delay    = opts.Value.DisplayDelay;
        _log      = log;
    }

    /// <summary>
    /// One frame per second from the display time of the last refresh, in time order.
    /// A second without traffic data has no frame: that is not silence.
    /// </summary>
    public IReadOnlyList<NoiseFrame> Timeline => _timeline;

    /// <summary>Noise shown at <paramref name="utcNow"/>, or null when there is no data for it.</summary>
    public NoiseFrame? FrameShownAt(DateTime utcNow)
    {
        var shown = WholeSecond(utcNow - _delay);
        return _timeline.FirstOrDefault(f => f.CapturedAtUtc == shown);
    }

    /// <summary>
    /// Called after every poll, even a failed one, and when the points, the airport or the
    /// track level change.
    /// </summary>
    public void Refresh(DateTime utcNow)
    {
        lock (_gate)
        {
            var sw     = System.Diagnostics.Stopwatch.StartNew();
            var shown  = WholeSecond(utcNow - _delay);
            var record = _recordedUtc < shown - MaxCatchUp ? shown - MaxCatchUp : _recordedUtc + OneSecond;
            var from   = record < shown ? record : shown;
            var count  = (int)(WholeSecond(utcNow) - from).TotalSeconds + 1;

            var aircraft = _sampler.EachSecond(from, count);
            var frames   = _computer.Compute(Enumerable.Range(0, count)
                .Select(s => (Utc: from.AddSeconds(s), Aircraft: aircraft[s]))
                .Where(i => _buffer.HasDataFor(i.Utc))
                .ToList());

            foreach (var frame in frames)
                if (frame.CapturedAtUtc >= record && frame.CapturedAtUtc <= shown) _history.PushFrame(frame);
            if (shown > _recordedUtc) _recordedUtc = shown;
            _timeline = frames.Where(f => f.CapturedAtUtc >= shown).ToList();

            _log.LogDebug("[LiveNoise] {Frames} seconds from {From:HH:mm:ss} computed in {Ms} ms.",
                frames.Count, from, sw.ElapsedMilliseconds);
        }
    }

    private static DateTime WholeSecond(DateTime t) => t.AddTicks(-(t.Ticks % TimeSpan.TicksPerSecond));
}

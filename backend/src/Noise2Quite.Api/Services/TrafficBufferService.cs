using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Thread-safe in-memory circular buffer for aircraft snapshots.
///
/// Design:
///   • Snapshots are appended in chronological order by the background poller.
///   • A LinkedList + lock gives O(1) append and O(1) front-purge while keeping
///     ordered traversal for the delayed-view query.
///   • Retention window: 2 minutes. Anything older is purged on each write.
///   • All timestamps are UTC.
/// </summary>
public sealed class TrafficBufferService
{
    private static readonly TimeSpan RetentionWindow = TimeSpan.FromMinutes(2);

    // LinkedList keeps insertion order; lock guards every read and write.
    private readonly LinkedList<AircraftSnapshot> _buffer = new();
    private readonly object _lock = new();

    private readonly ILogger<TrafficBufferService> _log;

    public TrafficBufferService(ILogger<TrafficBufferService> log)
    {
        _log = log;
    }

    // ─── Write ────────────────────────────────────────────────────────────────

    /// <summary>
    /// Appends a new snapshot and purges entries older than the retention window.
    /// </summary>
    public void Push(AircraftSnapshot snapshot)
    {
        lock (_lock)
        {
            _buffer.AddLast(snapshot);
            PurgeExpired(snapshot.CapturedAtUtc);
        }

        _log.LogDebug(
            "[TrafficBuffer] Pushed snapshot at {Time:HH:mm:ss} UTC – {Count} aircraft. Buffer size: {Size}.",
            snapshot.CapturedAtUtc, snapshot.Aircraft.Count, Count);
    }

    // ─── Read ─────────────────────────────────────────────────────────────────

    /// <summary>
    /// Returns the most-recent snapshot whose <see cref="AircraftSnapshot.CapturedAtUtc"/>
    /// is &lt;= (<paramref name="utcNow"/> − <paramref name="delay"/>), or
    /// <c>null</c> when no such snapshot exists yet.
    /// </summary>
    public AircraftSnapshot? GetSnapshotForDelayedView(DateTime utcNow, TimeSpan delay)
    {
        var cutoff = utcNow - delay;

        lock (_lock)
        {
            // Traverse from newest to oldest – first node that fits is the answer.
            var node = _buffer.Last;
            while (node is not null)
            {
                if (node.Value.CapturedAtUtc <= cutoff)
                    return node.Value;

                node = node.Previous;
            }
        }

        return null;
    }

    /// <summary>Current number of snapshots in the buffer (for diagnostics).</summary>
    public int Count
    {
        get { lock (_lock) { return _buffer.Count; } }
    }

    /// <summary>
    /// Returns the most-recently pushed snapshot (regardless of any delay window),
    /// or <c>null</c> when the buffer is empty.
    /// Used by <see cref="NoiseTickerService"/> for dead-reckoned 1-second ticks.
    /// </summary>
    public AircraftSnapshot? GetLatestSnapshot()
    {
        lock (_lock) { return _buffer.Last?.Value; }
    }

    // ─── Private ──────────────────────────────────────────────────────────────

    /// <summary>Removes all entries older than <see cref="RetentionWindow"/> from the front.</summary>
    private void PurgeExpired(DateTime utcNow)
    {
        // Already inside lock(_lock) when called.
        var cutoff = utcNow - RetentionWindow;
        while (_buffer.First is { } first && first.Value.CapturedAtUtc < cutoff)
        {
            _buffer.RemoveFirst();
        }
    }
}



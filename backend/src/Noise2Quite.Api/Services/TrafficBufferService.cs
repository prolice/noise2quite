using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Thread-safe in-memory circular buffer for aircraft snapshots.
///
/// Design:
///   • Snapshots are appended in chronological order by the background poller.
///   • A LinkedList + lock gives O(1) append and O(1) front-purge while keeping
///     ordered traversal for the delayed-view query.
///   • A snapshot expires after the display delay plus two missed polls. It is kept a little
///     longer: the noise history looks back one display delay further.
///   • All timestamps are UTC.
/// </summary>
public sealed class TrafficBufferService
{
    private readonly TimeSpan _maxAge;
    private readonly TimeSpan _delay;

    // LinkedList keeps insertion order; lock guards every read and write.
    private readonly LinkedList<AircraftSnapshot> _buffer = new();
    private readonly object _lock = new();

    private readonly ILogger<TrafficBufferService> _log;

    public TrafficBufferService(IOptions<TrafficPollerOptions> opts, ILogger<TrafficBufferService> log)
    {
        _maxAge = opts.Value.SnapshotMaxAge;
        _delay  = opts.Value.DisplayDelay;
        _log    = log;
    }

    // ─── Write ────────────────────────────────────────────────────────────────

    /// <summary>
    /// Appends a new snapshot and purges expired ones.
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
    /// <c>null</c> when there is none: just started, or OpenSky has stopped answering.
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
                    return node.Value.CapturedAtUtc >= utcNow - _maxAge ? node.Value : null;

                node = node.Previous;
            }
        }

        return null;
    }

    /// <summary>
    /// True when a snapshot covers <paramref name="displayUtc"/>: it had arrived by then, and
    /// had not expired when that instant was shown. Otherwise nothing is known about it.
    /// </summary>
    public bool HasDataFor(DateTime displayUtc)
    {
        var oldest = displayUtc + _delay - _maxAge;
        lock (_lock) return _buffer.Any(s => s.CapturedAtUtc <= displayUtc && s.CapturedAtUtc >= oldest);
    }

    /// <summary>Current number of snapshots in the buffer (for diagnostics).</summary>
    public int Count
    {
        get { lock (_lock) { return _buffer.Count; } }
    }

    /// <summary>
    /// Returns the most-recently pushed snapshot (regardless of any delay window),
    /// or <c>null</c> when the buffer is empty.
    /// </summary>
    public AircraftSnapshot? GetLatestSnapshot()
    {
        lock (_lock)
        {
            return _buffer.Last?.Value is { } last && last.CapturedAtUtc >= DateTime.UtcNow - _maxAge ? last : null;
        }
    }

    // ─── Private ──────────────────────────────────────────────────────────────

    /// <summary>Removes the entries nobody can ask for any more.</summary>
    private void PurgeExpired(DateTime utcNow)
    {
        // Already inside lock(_lock) when called.
        var cutoff = utcNow - _maxAge - _delay;
        while (_buffer.First is { } first && first.Value.CapturedAtUtc < cutoff)
        {
            _buffer.RemoveFirst();
        }
    }
}



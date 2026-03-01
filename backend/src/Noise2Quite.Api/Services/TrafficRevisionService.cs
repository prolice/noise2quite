namespace Noise2Quite.Api.Services;

/// <summary>
/// Provides a monotonically-increasing revision counter that increments on
/// every successful traffic snapshot ingestion.
///
/// Frontend clients cache smoothed tracks keyed by (icao24, stepSeconds, revision).
/// When the revision changes, the frontend treats all smoothed-track caches as stale
/// and reloads them — guaranteeing animation + debug track are always coherent.
///
/// Thread-safe: uses Interlocked for the counter and a volatile field for the timestamp.
/// </summary>
public sealed class TrafficRevisionService
{
    private long     _revision   = 0;
    private DateTime _updatedAt  = DateTime.UtcNow;

    /// <summary>Current revision number (starts at 0, incremented after each ingest).</summary>
    public long Revision   => Interlocked.Read(ref _revision);

    /// <summary>UTC timestamp of the last revision increment.</summary>
    public DateTime UpdatedAtUtc => _updatedAt;

    /// <summary>
    /// Called by <see cref="TrajectoryStoreService"/> after each successful
    /// <c>Ingest()</c> call completes.  Increments the revision and records the time.
    /// </summary>
    public long Increment()
    {
        var next   = Interlocked.Increment(ref _revision);
        _updatedAt = DateTime.UtcNow;
        return next;
    }
}


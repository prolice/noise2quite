using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

// ── NoiseFrame ────────────────────────────────────────────────────────────────
// One snapshot of ALL virtual noise points at a single instant.
// Produced by VirtualNoiseComputerService.ComputeAll() every second.
// Stored both in the live-slot (for the /live endpoint) and in the
// per-point 24h history (for graphs and statistics).

/// <summary>
/// Immutable snapshot of all virtual noise point levels at one instant in time.
/// Produced by <see cref="VirtualNoiseComputerService.ComputeAll"/> every second
/// and passed to <see cref="NoiseHistoryService.PushFrame"/> in one call.
/// </summary>
public sealed class NoiseFrame
{
    /// <summary>UTC timestamp of this frame.</summary>
    public DateTime CapturedAtUtc { get; init; }

    /// <summary>
    /// Compact per-point items — same shape as the API DTO, no per-aircraft detail.
    /// Immutable after construction; safe to share across threads.
    /// </summary>
    public IReadOnlyList<PointNoiseLiveItem> Items { get; init; } = [];
}

// ── NoiseHistoryService ───────────────────────────────────────────────────────

/// <summary>
/// Thread-safe in-memory store that keeps:
///
/// 1. A single live-snapshot slot (<see cref="LiveFrame"/>) updated atomically
///    every second.  The GET /api/points/noise/live endpoint reads this slot
///    with zero allocation and zero lock contention.
///
/// 2. A 24-hour per-point history of <see cref="NoiseObservation"/> records
///    for graphs and statistics.  Written by <see cref="PushFrame"/> which also
///    purges entries older than 24 h on every write.
///
/// Write path  : <see cref="PushFrame"/> (called once per second by
///               <see cref="NoiseTickerService"/> with a <see cref="NoiseFrame"/>).
///
/// Read paths  :
///   • <see cref="LiveFrame"/>     — live endpoint (lock-free volatile read)
///   • <see cref="GetLatest"/>     — single point latest value
///   • <see cref="GetHistory"/>    — single point 24h list (graphs)
///   • <see cref="PointCount"/>    — diagnostic
///
/// Memory budget at 1 Hz / 19 points / 24 h:
///   ≈ 19 × 86 400 × ~80 bytes (NoiseObservation without contributions) ≈ 130 MB
/// The per-point contributions list is intentionally NOT stored from tick frames
/// (contributions come only from the 15-second ComputeAndStore() call to keep
/// the 1 Hz history lightweight).
/// </summary>
public sealed class NoiseHistoryService
{
    private static readonly TimeSpan RetentionWindow = TimeSpan.FromHours(24);

    // ── Live slot (lock-free, updated every second) ──────────────────────────
    // Interlocked.Exchange provides an atomic reference swap so any thread
    // reading LiveFrame always sees a fully initialised NoiseFrame object.
    // volatile is NOT used here — Interlocked already establishes full memory fences.
    private NoiseFrame? _liveFrame;

    /// <summary>
    /// The most recent frame produced by the 1-second ticker.
    /// Null until the first tick completes.
    /// Reads are lock-free (Interlocked.Exchange on write → full memory fence).
    /// </summary>
    public NoiseFrame? LiveFrame => Interlocked.CompareExchange(ref _liveFrame, null, null);

    // ── Per-point 24h history ────────────────────────────────────────────────
    // One LinkedList per pointId: O(1) append + O(1) front-purge.
    private readonly Dictionary<string, LinkedList<NoiseObservation>> _store =
        new(StringComparer.OrdinalIgnoreCase);

    // ── Latest-with-contributions slot ───────────────────────────────────────
    // Updated exclusively by Push() (15-second ADS-B cadence).
    // These observations carry the full per-aircraft Contributions list and
    // are what the popup "Aircraft" tab needs.
    // The 1-second PushFrame() path intentionally does NOT touch this slot
    // because its frames have empty Contributions to keep memory low.
    private readonly Dictionary<string, NoiseObservation> _latestWithContribs =
        new(StringComparer.OrdinalIgnoreCase);

    private readonly object _lock = new();
    private readonly ILogger<NoiseHistoryService> _log;

    public NoiseHistoryService(ILogger<NoiseHistoryService> log) => _log = log;

    // ─── Write ────────────────────────────────────────────────────────────────

    /// <summary>
    /// Primary write path.  Called once per second by <see cref="NoiseTickerService"/>
    /// with the full set of computed point levels.
    ///
    /// Operations performed:
    ///   1. Atomically replaces the live-snapshot slot (lock-free volatile write).
    ///   2. Under a single lock: appends a lightweight <see cref="NoiseObservation"/>
    ///      for each point (no per-aircraft contributions) and purges entries
    ///      older than 24 h.
    /// </summary>
    public void PushFrame(NoiseFrame frame)
    {
        // 1 ── Atomic live-slot update (lock-free) ───────────────────────────
        // Exchange the reference atomically — establishes a full memory fence
        // so subsequent readers always see the complete, initialised frame.
        Interlocked.Exchange(ref _liveFrame, frame);

        // 2 ── Per-point history (single lock for all points in this frame) ──
        // Acquiring one lock for the whole frame is more efficient than N
        // per-point locks when the point count is small (≤ 50).
        lock (_lock)
        {
            // Purge uses wall-clock UtcNow (not frame.CapturedAtUtc) so a stray
            // frame with a future-dated timestamp cannot evict legitimate older
            // observations from the ring buffer.
            var purgeCutoff = DateTime.UtcNow;
            foreach (var item in frame.Items)
            {
                if (!_store.TryGetValue(item.PointId, out var list))
                {
                    list = new LinkedList<NoiseObservation>();
                    _store[item.PointId] = list;
                }

                // Store a lightweight observation (empty contributions list)
                // to keep the 1 Hz history compact.
                var obs = new NoiseObservation(
                    CapturedAtUtc: frame.CapturedAtUtc,
                    LpTotal_dB:    item.LpTotal_dB,
                    AircraftCount: item.AircraftCount,
                    Contributions: []);

                list.AddLast(obs);
                Purge(list, purgeCutoff);
            }
        }

        _log.LogTrace("[NoiseHistory] Frame {Time:HH:mm:ss.fff} stored – {N} points.",
            frame.CapturedAtUtc, frame.Items.Count);
    }

    /// <summary>Called when there is no recent traffic data: no value is live any more.</summary>
    public void ClearLive() => Interlocked.Exchange(ref _liveFrame, null);

    /// <summary>
    /// Per-point write used by <see cref="VirtualNoiseComputerService.ComputeAndStore"/>
    /// (15-second ADS-B cadence) and by POST /api/points/noise/compute (1 Hz client path).
    /// Sanitises non-finite Lp values before storage.
    /// Does NOT update the live-slot (the ticker owns that).
    /// DOES update the latest-with-contributions slot so the popup Aircraft tab
    /// always has the most recent full observation.
    /// Contributions are stored ONLY in the latest-with-contributions slot; the
    /// history ring buffer always receives a lightweight observation so memory usage
    /// stays bounded regardless of the call frequency.
    /// </summary>
    public void Push(string pointId, NoiseObservation observation)
    {
        if (!double.IsFinite(observation.LpTotal_dB))
            observation = observation with { LpTotal_dB = 0.0 };

        lock (_lock)
        {
            // Update the contributions slot (used by the popup Aircraft tab)
            _latestWithContribs[pointId] = observation;

            if (!_store.TryGetValue(pointId, out var list))
            {
                list = new LinkedList<NoiseObservation>();
                _store[pointId] = list;
            }

            // Strip contributions from the ring-buffer entry to limit memory growth.
            // The history graph only needs Lp + aircraft count + timestamp.
            var lightweight = observation.Contributions.Count > 0
                ? observation with { Contributions = [] }
                : observation;

            list.AddLast(lightweight);
            Purge(list, DateTime.UtcNow);
        }

        _log.LogDebug("[NoiseHistory] {PointId} Lp={Lp:F1} dB  aircraft={N}",
            pointId, observation.LpTotal_dB, observation.AircraftCount);
    }

    // ─── Read ─────────────────────────────────────────────────────────────────

    /// <summary>
    /// Returns the most recent observation from the 1Hz history for
    /// <paramref name="pointId"/> (lightweight — contributions list is empty).
    /// Used by the Noise tab gauge and the /live endpoint.
    /// </summary>
    public NoiseObservation? GetLatest(string pointId)
    {
        lock (_lock)
            return _store.TryGetValue(pointId, out var list) ? list.Last?.Value : null;
    }

    /// <summary>
    /// Returns the most recent observation that carries full per-aircraft
    /// <see cref="NoiseObservation.Contributions"/> (written by the 15s path).
    /// Returns <c>null</c> when no 15s observation has been stored yet.
    /// Used by the popup Aircraft tab and <see cref="PointNoiseResponse"/>.
    /// </summary>
    public NoiseObservation? GetLatestWithContributions(string pointId)
    {
        lock (_lock)
            return _latestWithContribs.TryGetValue(pointId, out var obs) ? obs : null;
    }

    /// <summary>All 24h observations for one point, oldest-first.</summary>
    public IReadOnlyList<NoiseObservation> GetHistory(string pointId)
    {
        lock (_lock)
        {
            if (!_store.TryGetValue(pointId, out var list) || list.Count == 0)
                return [];

            return list.ToList().AsReadOnly();
        }
    }

    /// <summary>Number of distinct points that have received at least one observation.</summary>
    public int PointCount { get { lock (_lock) return _store.Count; } }

    /// <summary>
    /// Clears ALL stored history and the live frame.
    /// Called by <see cref="AirportSwitchService"/> when the active airport
    /// changes so stale point-keyed data from the previous airport is not served.
    /// </summary>
    public void Reset()
    {
        Interlocked.Exchange(ref _liveFrame, null);
        lock (_lock)
        {
            _store.Clear();
            _latestWithContribs.Clear();
        }
        _log.LogInformation("[NoiseHistory] History reset (airport switch).");
    }

    // ─── Private ──────────────────────────────────────────────────────────────

    private static void Purge(LinkedList<NoiseObservation> list, DateTime utcNow)
    {
        var cutoff = utcNow - RetentionWindow;
        while (list.First is { } first && first.Value.CapturedAtUtc < cutoff)
            list.RemoveFirst();
    }
}


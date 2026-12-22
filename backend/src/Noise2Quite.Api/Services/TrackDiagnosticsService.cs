using System.Collections.Concurrent;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

// ── DTOs (internal data captured per-ingest) ──────────────────────────────────

/// <summary>
/// Snapshot of all metrics recorded during one trajectory-ingest cycle for
/// a single aircraft.  Written by <see cref="TrajectoryStoreService"/> and
/// read by the debug endpoints.
/// </summary>
public sealed record IngestDiagnosticsSnapshot(
    string   Icao24,
    DateTime CapturedAtUtc,

    // ── Pipeline input/output ─────────────────────────────────────────────────
    int      RawPointsTotal,
    int      ValidPointsCount,
    int      SmoothedPointsCount,

    // ── Outlier breakdown ─────────────────────────────────────────────────────
    int      OutliersRejected,
    int      OutliersAltCeiling,
    int      OutliersSpeedCeiling,
    int      OutliersPositionJump,
    int      OutliersOnGround,

    // ── Gap statistics (seconds between consecutive valid points) ─────────────
    double   GapAvgSec,
    double   GapP50Sec,
    double   GapP90Sec,
    double   GapMaxSec,
    double   CoverageWindowSec,

    // ── Interpolation / smoothing metadata ───────────────────────────────────
    double   InterpolationRatio,   // validPoints / rawTotal
    bool     SmoothingApplied,     // SmoothedPoints was built
    int      ChaikinIterations,    // always 0: Chaikin is no longer used
    double[] GaussianWeights,      // kernel centred on the sample
    string   SmoothingAlgorithm,   // readable name

    // ── Tier decision ─────────────────────────────────────────────────────────
    int      TierChosen,           // 1/2/3
    string   TierLabel,            // "Raw", "Interpolated", "SmoothedInterpolated"
    string[] TierReasons,          // human-readable explanation list

    // ── Processing time ───────────────────────────────────────────────────────
    long     ProcessingMs          // stopwatch ms for the full ingest cycle
);

// ─────────────────────────────────────────────────────────────────────────────

/// <summary>
/// Aggregated statistics over a rolling time window (default 10 min).
/// </summary>
public sealed record AggregatedTrackStats(
    DateTime WindowStart,
    DateTime WindowEnd,
    int      WindowSec,

    // ── Totals ────────────────────────────────────────────────────────────────
    int      IngestCyclesTotal,
    int      AircraftTracked,
    int      RawPointsTotal,
    int      ValidPointsTotal,
    int      SmoothedPointsTotal,
    int      OutliersTotal,

    // ── Outlier buckets ───────────────────────────────────────────────────────
    int      OutliersAltCeiling,
    int      OutliersSpeedCeiling,
    int      OutliersPositionJump,
    int      OutliersOnGround,

    // ── Interpolation / smoothing ratios ─────────────────────────────────────
    double   InterpolationRatioAvg,
    int      SmoothingAppliedCount,

    // ── Gap percentiles (seconds) ─────────────────────────────────────────────
    double   GapAvgSec,
    double   GapP50Sec,
    double   GapP90Sec,
    double   GapMaxSec,

    // ── Processing time percentiles (ms) ─────────────────────────────────────
    double   ProcAvgMs,
    double   ProcP90Ms,
    double   ProcMaxMs,

    // ── Tier distribution ─────────────────────────────────────────────────────
    int      Tier1Count,
    int      Tier2Count,
    int      Tier3Count
);

// ─────────────────────────────────────────────────────────────────────────────

/// <summary>
/// In-memory ring buffer that captures per-aircraft track diagnostics as they are
/// computed during normal trajectory ingestion.
///
/// Responsibilities:
///   • Record() — called by TrajectoryStoreService after every ingest cycle.
///   • GetLatest() — retrieves the most recent snapshot for one aircraft.
///   • GetAggregated() — computes rolling-window statistics across all aircraft.
///   • Auto-eviction every 10 minutes.
///
/// Thread-safety: ConcurrentDictionary for per-aircraft buckets; each bucket
/// uses a fixed-size circular array with an Interlocked write index.
///
/// Memory bound:
///   MAX_PER_AIRCRAFT × MAX_AIRCRAFT × ~400 bytes ≈ 200 × 500 × 400 = ~40 MB worst case.
///   In practice the 10-minute window keeps the ring buffer lean (≤ ~24 entries per aircraft
///   at the 30-second OpenSky cadence).
/// </summary>
public sealed class TrackDiagnosticsService
{
    // ── Ring-buffer constants ────────────────────────────────────────────────
    private const int MaxPerAircraft  = 40;   // 40 × 30 s = 20 min at maximum retention
    private const int MaxAircraftKeys = 1_000; // purge oldest aircraft when exceeded
    private static readonly TimeSpan PurgeAge  = TimeSpan.FromMinutes(30);

    private readonly ConcurrentDictionary<string, SnapRingBuffer> _byAircraft = new(StringComparer.OrdinalIgnoreCase);
    private readonly Timer _purgeTimer;

    public TrackDiagnosticsService()
    {
        _purgeTimer = new Timer(_ => Purge(), null, TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(5));
    }

    // ── Public API ────────────────────────────────────────────────────────────

    /// <summary>
    /// Records a new diagnostics snapshot for <paramref name="icao24"/>.
    /// Called once per ingest cycle inside <see cref="TrajectoryStoreService"/>.
    /// </summary>
    public void Record(IngestDiagnosticsSnapshot snap)
    {
        var buf = _byAircraft.GetOrAdd(snap.Icao24, _ => new SnapRingBuffer(MaxPerAircraft));
        buf.Push(snap);
    }

    /// <summary>
    /// Returns the most recent diagnostics snapshot for <paramref name="icao24"/>,
    /// or null if this aircraft has never been seen.
    /// </summary>
    public IngestDiagnosticsSnapshot? GetLatest(string icao24)
    {
        if (_byAircraft.TryGetValue(icao24.Trim().ToLowerInvariant(), out var buf))
            return buf.Latest;
        return null;
    }

    /// <summary>
    /// Computes aggregated statistics over all entries within the last
    /// <paramref name="windowSec"/> seconds.
    /// </summary>
    public AggregatedTrackStats GetAggregated(int windowSec = 600)
    {
        var cutoff = DateTime.UtcNow.AddSeconds(-windowSec);
        var snaps  = new List<IngestDiagnosticsSnapshot>(512);

        foreach (var buf in _byAircraft.Values)
        {
            foreach (var s in buf.GetAll())
                if (s.CapturedAtUtc >= cutoff) snaps.Add(s);
        }

        var windowStart = cutoff;
        var windowEnd   = DateTime.UtcNow;

        if (snaps.Count == 0)
            return new AggregatedTrackStats(
                windowStart, windowEnd, windowSec,
                0, 0, 0, 0, 0, 0,
                0, 0, 0, 0,
                0, 0,
                0, 0, 0, 0,
                0, 0, 0,
                0, 0, 0);

        var aircraft = snaps.Select(s => s.Icao24).Distinct(StringComparer.OrdinalIgnoreCase).Count();

        // Gap percentiles: collect all individual gap samples
        var allGaps  = snaps.Where(s => s.GapAvgSec > 0).Select(s => s.GapAvgSec).OrderBy(x => x).ToList();
        var allGapsMax = snaps.Select(s => s.GapMaxSec).ToList();
        var allProc  = snaps.Select(s => (double)s.ProcessingMs).OrderBy(x => x).ToList();

        return new AggregatedTrackStats(
            WindowStart:             windowStart,
            WindowEnd:               windowEnd,
            WindowSec:               windowSec,

            IngestCyclesTotal:       snaps.Count,
            AircraftTracked:         aircraft,
            RawPointsTotal:          snaps.Sum(s => s.RawPointsTotal),
            ValidPointsTotal:        snaps.Sum(s => s.ValidPointsCount),
            SmoothedPointsTotal:     snaps.Sum(s => s.SmoothedPointsCount),
            OutliersTotal:           snaps.Sum(s => s.OutliersRejected),

            OutliersAltCeiling:      snaps.Sum(s => s.OutliersAltCeiling),
            OutliersSpeedCeiling:    snaps.Sum(s => s.OutliersSpeedCeiling),
            OutliersPositionJump:    snaps.Sum(s => s.OutliersPositionJump),
            OutliersOnGround:        snaps.Sum(s => s.OutliersOnGround),

            InterpolationRatioAvg:   snaps.Average(s => s.InterpolationRatio),
            SmoothingAppliedCount:   snaps.Count(s => s.SmoothingApplied),

            GapAvgSec:               allGaps.Count  > 0 ? allGaps.Average() : 0,
            GapP50Sec:               Percentile(allGaps, 0.50),
            GapP90Sec:               Percentile(allGaps, 0.90),
            GapMaxSec:               allGapsMax.Count > 0 ? allGapsMax.Max() : 0,

            ProcAvgMs:               allProc.Count > 0 ? allProc.Average() : 0,
            ProcP90Ms:               Percentile(allProc, 0.90),
            ProcMaxMs:               allProc.Count > 0 ? allProc.Max() : 0,

            Tier1Count:              snaps.Count(s => s.TierChosen == 1),
            Tier2Count:              snaps.Count(s => s.TierChosen == 2),
            Tier3Count:              snaps.Count(s => s.TierChosen == 3)
        );
    }

    // ── Internals ─────────────────────────────────────────────────────────────

    private static double Percentile(List<double> sorted, double p)
    {
        if (sorted.Count == 0) return 0;
        if (sorted.Count == 1) return sorted[0];
        var idx = (sorted.Count - 1) * p;
        var lo  = (int)Math.Floor(idx);
        var hi  = Math.Min(lo + 1, sorted.Count - 1);
        return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
    }

    private void Purge()
    {
        var cutoff = DateTime.UtcNow - PurgeAge;

        foreach (var kv in _byAircraft)
        {
            var latest = kv.Value.Latest;
            if (latest is not null && latest.CapturedAtUtc < cutoff)
                _byAircraft.TryRemove(kv.Key, out _);
        }

        // Hard cap: evict the oldest aircraft when the dictionary is too large
        if (_byAircraft.Count > MaxAircraftKeys)
        {
            var oldest = _byAircraft
                .OrderBy(kv => kv.Value.Latest?.CapturedAtUtc ?? DateTime.MinValue)
                .Take(_byAircraft.Count - MaxAircraftKeys)
                .Select(kv => kv.Key)
                .ToList();
            foreach (var key in oldest)
                _byAircraft.TryRemove(key, out _);
        }
    }

    // ── Fixed-size ring buffer ─────────────────────────────────────────────────

    private sealed class SnapRingBuffer(int capacity)
    {
        private readonly IngestDiagnosticsSnapshot?[] _ring = new IngestDiagnosticsSnapshot?[capacity];
        private int _writeIdx;
        private int _count;

        internal IngestDiagnosticsSnapshot? Latest
        {
            get
            {
                lock (_ring)
                {
                    if (_count == 0) return null;
                    var idx = (_writeIdx - 1 + _ring.Length) % _ring.Length;
                    return _ring[idx];
                }
            }
        }

        internal void Push(IngestDiagnosticsSnapshot snap)
        {
            lock (_ring)
            {
                _ring[_writeIdx] = snap;
                _writeIdx        = (_writeIdx + 1) % _ring.Length;
                if (_count < _ring.Length) _count++;
            }
        }

        internal IEnumerable<IngestDiagnosticsSnapshot> GetAll()
        {
            lock (_ring)
            {
                var result = new List<IngestDiagnosticsSnapshot>(_count);
                for (var i = 0; i < _count; i++)
                {
                    var idx = (_writeIdx - 1 - i + _ring.Length * 2) % _ring.Length;
                    if (_ring[idx] is { } s) result.Add(s);
                }
                return result;
            }
        }
    }
}


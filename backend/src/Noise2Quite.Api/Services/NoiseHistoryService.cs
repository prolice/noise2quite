using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>Noise at every virtual point during one second.</summary>
public sealed class NoiseFrame
{
    public DateTime CapturedAtUtc { get; init; }
    public IReadOnlyList<PointNoiseLiveItem> Items { get; init; } = [];
}

/// <summary>
/// Noise of the last 24 hours at every point, in memory.
///
/// Every second goes into a slot of <see cref="SlotSeconds"/> seconds that keeps its energy,
/// its loudest second and how many seconds it covers. That is all a Leq, an Lmax and a count
/// of events need, for 140 kB per point instead of one object per second.
///
/// Written only by <see cref="LiveNoiseService"/>, once per second of the day.
/// </summary>
public sealed class NoiseHistoryService
{
    public const int SlotSeconds = 10;
    private const int SlotCount = 24 * 3600 / SlotSeconds;

    /// <summary>Silence that separates two events, in seconds.</summary>
    private const int EventGapSeconds = 30;

    private struct Slot
    {
        public double Energy;        // Σ 10^(Lp/10) over the seconds with aircraft
        public float  Lmax_dB;
        public byte   Seconds;       // covered by data; the others are unknown, not silent
        public byte   MaxAircraft;
        public byte   FirstHeard;    // seconds from the start of the slot, when MaxAircraft > 0
        public byte   LastHeard;
    }

    /// <summary>Slot n (counted from the epoch) is at index n % SlotCount.</summary>
    private sealed class Ring
    {
        public readonly Slot[] Slots = new Slot[SlotCount];
        public long Newest = -1;
        public int  Seconds;
    }

    private readonly Dictionary<string, Ring> _points = new(StringComparer.OrdinalIgnoreCase);
    private readonly object _lock = new();
    private readonly ILogger<NoiseHistoryService> _log;

    public NoiseHistoryService(ILogger<NoiseHistoryService> log) => _log = log;

    // ─── Write ────────────────────────────────────────────────────────────────

    /// <summary>Adds one second. The caller never adds the same second twice.</summary>
    public void PushFrame(NoiseFrame frame)
    {
        var second = SecondOf(frame.CapturedAtUtc);
        lock (_lock)
        {
            foreach (var item in frame.Items)
            {
                if (!_points.TryGetValue(item.PointId, out var ring))
                    _points[item.PointId] = ring = new Ring();
                Add(ring, second, item.LpTotal_dB, item.AircraftCount);
            }
        }
    }

    private static void Add(Ring ring, long second, double level_dB, int aircraft)
    {
        var n = second / SlotSeconds;
        if (n <= ring.Newest - SlotCount) return;

        // The slots passed since the last write still hold yesterday's values.
        for (var old = Math.Max(ring.Newest + 1, n - SlotCount + 1); old <= n; old++)
        {
            ref var expired = ref ring.Slots[old % SlotCount];
            ring.Seconds -= expired.Seconds;
            expired = default;
        }
        ring.Newest = Math.Max(ring.Newest, n);

        ref var slot = ref ring.Slots[n % SlotCount];
        slot.Seconds++;
        ring.Seconds++;
        if (aircraft == 0) return;

        var offset = (byte)(second % SlotSeconds);
        if (slot.MaxAircraft == 0)
        {
            slot.Lmax_dB    = (float)level_dB;
            slot.FirstHeard = slot.LastHeard = offset;
        }
        slot.Energy     += Math.Pow(10.0, level_dB / 10.0);
        slot.Lmax_dB     = Math.Max(slot.Lmax_dB, (float)level_dB);
        slot.MaxAircraft = (byte)Math.Max(slot.MaxAircraft, Math.Min(aircraft, byte.MaxValue));
        slot.FirstHeard  = Math.Min(slot.FirstHeard, offset);
        slot.LastHeard   = Math.Max(slot.LastHeard, offset);
    }

    // ─── Read ─────────────────────────────────────────────────────────────────

    /// <summary>Number of seconds recorded for one point.</summary>
    public int GetCount(string pointId)
    {
        lock (_lock) return _points.TryGetValue(pointId, out var ring) ? ring.Seconds : 0;
    }

    /// <summary>
    /// Noise between two instants, in steps of <paramref name="resolutionSeconds"/> (rounded to
    /// whole slots), oldest first, with the statistics of the whole period. Steps without any
    /// data are left out.
    /// </summary>
    public (IReadOnlyList<NoiseHistoryStep> Steps, NoiseStatistics Statistics) GetHistory(
        string pointId, DateTime fromUtc, DateTime toUtc, int resolutionSeconds)
    {
        var perStep = Math.Max(1, resolutionSeconds / SlotSeconds);
        var steps   = new List<NoiseHistoryStep>();
        var total   = new Sum();
        var step    = new Sum();
        long current = -1;
        var events  = 0;
        long? lastHeard = null;

        void Close()
        {
            if (step.Seconds > 0)
                steps.Add(new NoiseHistoryStep(
                    DateTime.UnixEpoch.AddSeconds(current * perStep * SlotSeconds),
                    step.Leq, step.Lmax, step.Aircraft, step.Seconds));
            step = new Sum();
        }

        lock (_lock)
        {
            if (!_points.TryGetValue(pointId, out var ring)) return (steps, total.Statistics(0));

            var first = Math.Max(SecondOf(fromUtc) / SlotSeconds, Math.Max(0, ring.Newest - SlotCount + 1));
            var last  = Math.Min(SecondOf(toUtc) / SlotSeconds, ring.Newest);
            for (var n = first; n <= last; n++)
            {
                var slot = ring.Slots[n % SlotCount];
                if (slot.Seconds == 0) continue;

                if (n / perStep != current) { Close(); current = n / perStep; }
                step.Add(slot);
                total.Add(slot);

                if (slot.MaxAircraft == 0) continue;
                if (lastHeard is null || n * SlotSeconds + slot.FirstHeard - lastHeard > EventGapSeconds) events++;
                lastHeard = n * SlotSeconds + slot.LastHeard;
            }
        }
        Close();
        return (steps, total.Statistics(events));
    }

    /// <summary>
    /// Forgets everything. Called by <see cref="AirportSwitchService"/>: another airport has
    /// other points.
    /// </summary>
    public void Reset()
    {
        lock (_lock) _points.Clear();
        _log.LogInformation("[NoiseHistory] History reset (airport switch).");
    }

    // ─── Private ──────────────────────────────────────────────────────────────

    private static long SecondOf(DateTime utc)
        => Math.Max(0, (utc.Ticks - DateTime.UnixEpoch.Ticks) / TimeSpan.TicksPerSecond);

    private struct Sum
    {
        private double _energy;
        private float  _max;
        public int Seconds;
        public int Aircraft;

        public void Add(in Slot slot)
        {
            if (slot.MaxAircraft > 0) _max = Aircraft == 0 ? slot.Lmax_dB : Math.Max(_max, slot.Lmax_dB);
            _energy += slot.Energy;
            Seconds += slot.Seconds;
            Aircraft = Math.Max(Aircraft, slot.MaxAircraft);
        }

        public readonly double? Leq  => Aircraft > 0 ? Math.Round(10.0 * Math.Log10(_energy / Seconds), 2) : null;
        public readonly double? Lmax => Aircraft > 0 ? Math.Round(_max, 2) : null;
        public readonly NoiseStatistics Statistics(int events) => new(Leq, Lmax, events, Seconds / 60.0);
    }
}

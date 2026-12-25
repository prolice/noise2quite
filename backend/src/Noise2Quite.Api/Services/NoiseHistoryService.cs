using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>Noise at every virtual point during one second.</summary>
public sealed class NoiseFrame
{
    public DateTime CapturedAtUtc { get; init; }
    public IReadOnlyList<PointNoiseLiveItem> Items { get; init; } = [];
}

/// <summary>
/// Noise of the last 24 hours at every point, in memory. <see cref="NoiseArchiveService"/> puts it in
/// durable storage and brings it back after a restart.
///
/// Every second goes into a slot of <see cref="SlotSeconds"/> seconds that keeps its energy,
/// its loudest second and how many seconds it covers. That is all a Leq, an Lmax and a count
/// of events need, for 140 kB per point instead of one object per second.
///
/// Written only by <see cref="LiveNoiseService"/>, once per second of the day.
/// </summary>
public sealed class NoiseHistoryService
{
    public const int SlotSeconds = NoiseSlot.Seconds10;
    private const int SlotCount = 24 * 3600 / SlotSeconds;

    /// <summary>Silence that separates two events, in seconds.</summary>
    private const int EventGapSeconds = 30;

    /// <summary>Slot n (counted from the epoch) is at index n % SlotCount.</summary>
    private sealed class Ring
    {
        public readonly NoiseSlot[] Slots = new NoiseSlot[SlotCount];
        public long Newest = -1;
        public int  Seconds;

        public required string Series;
        public bool Restored;
        public readonly HashSet<long> ChangedHours = [];   // counted from the epoch
        public readonly List<NoisePass> Passes = [];       // of the last 24 hours
    }

    private readonly Dictionary<string, Ring> _points = new(StringComparer.OrdinalIgnoreCase);
    private readonly object _lock = new();
    private readonly ILogger<NoiseHistoryService> _log;
    private readonly NoisePassTracker _tracker = new();

    /// <summary>After a longer failure of the storage, what could not be saved is given up.</summary>
    private static readonly TimeSpan LongestOutage = TimeSpan.FromDays(3);

    // To be saved, for the archive only.
    private readonly bool _archived;
    private readonly Dictionary<(string Series, DateTime StartUtc), NoiseHour> _unsavedHours = [];
    private readonly List<(string Series, NoisePass Pass)> _unsavedPasses = [];

    /// <param name="archived">False: nothing is set aside for <see cref="NoiseArchiveService"/>.</param>
    public NoiseHistoryService(ILogger<NoiseHistoryService> log, bool archived = false)
        => (_log, _archived) = (log, archived);

    // ─── Write ────────────────────────────────────────────────────────────────

    /// <summary>Adds one second. The caller never adds the same second twice.</summary>
    public void PushFrame(NoiseFrame frame)
    {
        var second = SecondOf(frame.CapturedAtUtc);
        lock (_lock)
        {
            KeepEndedPasses(frame.CapturedAtUtc);   // first: an aircraft that comes back is another pass
            foreach (var item in frame.Items)
            {
                var series = item.Series ?? item.PointId;
                if (!_points.TryGetValue(item.PointId, out var ring) || ring.Series != series)
                {
                    if (ring is not null) SetAside(ring);   // the point was moved
                    _points[item.PointId] = ring = new Ring { Series = series };
                }
                Add(ring, second, item.LpTotal_dB, item.AircraftCount);
                if (_archived) ring.ChangedHours.Add(second / 3600);
                if (item.Contributions is { Count: > 0 } heard) _tracker.Add(item.PointId, series, frame.CapturedAtUtc, heard, item.Settings);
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

    private void KeepEndedPasses(DateTime utc)
    {
        foreach (var (series, pass) in _tracker.Ended(utc))
        {
            if (_archived) _unsavedPasses.Add((series, pass));
            if (_points.Values.FirstOrDefault(r => r.Series == series) is not { } ring) continue;
            ring.Passes.RemoveAll(p => p.StartUtc < utc.AddHours(-24));
            ring.Passes.Add(pass);
        }
    }

    // ─── Archive ──────────────────────────────────────────────────────────────

    /// <summary>What changed since the last call. To be given back when it could not be saved.</summary>
    public (IReadOnlyList<NoiseHour> Hours, IReadOnlyList<(string Series, NoisePass Pass)> Passes) TakeUnsaved()
    {
        lock (_lock)
        {
            foreach (var ring in _points.Values) SetAside(ring);
            var taken = (_unsavedHours.Values.ToList(), _unsavedPasses.ToList());
            _unsavedHours.Clear();
            _unsavedPasses.Clear();
            return taken;
        }
    }

    public void GiveBack(IEnumerable<NoiseHour> hours, IEnumerable<(string Series, NoisePass Pass)> passes, DateTime utcNow)
    {
        lock (_lock)
        {
            foreach (var hour in hours.Where(h => h.StartUtc > utcNow - LongestOutage)) SetAside(hour);
            _unsavedPasses.InsertRange(0, passes.Where(p => p.Pass.StartUtc > utcNow - LongestOutage));
        }
    }

    /// <summary>The series that are being recorded without what was saved before the start of the server.</summary>
    public IReadOnlyList<string> SeriesToRestore()
    {
        lock (_lock) return _points.Values.Where(r => !r.Restored).Select(r => r.Series).ToList();
    }

    /// <summary>Fills the slots that this process did not record itself.</summary>
    public void Restore(string series, IEnumerable<NoiseHour> hours, IEnumerable<NoisePass> passes)
    {
        lock (_lock)
        {
            if (_points.Values.FirstOrDefault(r => r.Series == series) is not { } ring) return;
            ring.Restored = true;
            foreach (var hour in hours)
            {
                var first = SecondOf(hour.StartUtc) / SlotSeconds;
                for (var i = 0; i < hour.Slots.Length; i++)
                {
                    var n = first + i;
                    if (n > ring.Newest || n <= ring.Newest - SlotCount) continue;
                    ref var slot = ref ring.Slots[n % SlotCount];
                    if (slot.Seconds > 0) continue;
                    slot = hour.Slots[i];
                    ring.Seconds += slot.Seconds;
                }
            }
            ring.Passes.InsertRange(0, passes.Where(p => !ring.Passes.Contains(p)).ToList());
        }
    }

    private void SetAside(Ring ring)
    {
        foreach (var h in ring.ChangedHours)
            SetAside(HourOf(ring, h));
        ring.ChangedHours.Clear();
    }

    private void SetAside(NoiseHour hour)
        => _unsavedHours[(hour.Series, hour.StartUtc)] = hour.MergedWith(_unsavedHours.GetValueOrDefault((hour.Series, hour.StartUtc)));

    private static NoiseHour HourOf(Ring ring, long hour)
    {
        var slots = new NoiseSlot[NoiseHour.SlotCount];
        for (var i = 0; i < slots.Length; i++)
        {
            var n = hour * NoiseHour.SlotCount + i;
            if (n <= ring.Newest && n > ring.Newest - SlotCount) slots[i] = ring.Slots[n % SlotCount];
        }
        return new NoiseHour(ring.Series, DateTime.UnixEpoch.AddHours(hour), slots);
    }

    // ─── Read ─────────────────────────────────────────────────────────────────

    /// <summary>The last 24 hours of a series: total of each hour, and passes, oldest first.</summary>
    public (IReadOnlyList<NoiseHourTotal> Hours, IReadOnlyList<NoisePass> Passes) GetRecent(string series, DateTime utcNow)
    {
        lock (_lock)
        {
            if (_points.Values.FirstOrDefault(r => r.Series == series) is not { } ring) return ([], []);
            var last = ring.Newest / NoiseHour.SlotCount;
            return (Enumerable.Range(0, 25).Select(i => HourOf(ring, last - i).Total).Where(t => t.Seconds > 0).ToList(),
                    ring.Passes.Where(p => p.StartUtc >= utcNow.AddHours(-24)).ToList());
        }
    }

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
        lock (_lock)
        {
            foreach (var ring in _points.Values) SetAside(ring);
            _points.Clear();
        }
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

        public void Add(in NoiseSlot slot)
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

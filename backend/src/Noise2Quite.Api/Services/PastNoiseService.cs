using System.IO.Compression;
using System.Text.Json;
using Microsoft.Extensions.Caching.Memory;
using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>Consecutive seconds with aircraft heard.</summary>
/// <param name="First">Seconds after the start of the period.</param>
public sealed record NoiseRun(int First, List<double> Lp_dB);

/// <summary>Noise of one station during a past period.</summary>
/// <param name="Runs">In time order. Between them, nothing is heard, or nothing is known (<paramref name="Gaps"/>).</param>
/// <param name="Levels">Lden and its parts for this period only, and every aircraft heard, in time order.</param>
public sealed record StationNoise(
    string PointId, string PointName, long FromUtc, long ToUtc,
    IReadOnlyList<NoiseRun> Runs, IReadOnlyList<HistoryGap> Gaps, NoiseIndicators Levels);

/// <summary>What one flight alone did at one station.</summary>
public sealed record FlightNoise(
    string PointId, string PointName, long StartUtc, long LoudestUtc, long EndUtc, double Lmax_dB, double Sel_dB, double Distance_m);

/// <summary>What one flight alone makes heard at an address.</summary>
/// <param name="StartUtc">Start of the flight (Unix seconds). The first second of a run is counted from it, and may be before it: the estimated way out of the stand.</param>
/// <param name="GroundM">Height of the ground there, above sea level.</param>
public sealed record FlightAtPlace(long StartUtc, double GroundM, IReadOnlyList<NoiseRun> Runs);

/// <param name="Recorded">Share of the day with traffic data, 0 to 1.</param>
public sealed record DayLevel(DateOnly Date, double? Lden_dB, int PassCount, double Recorded);

/// <summary>Noise of one station over many days, from what was computed each morning.</summary>
/// <param name="DaysAsked">Up to yesterday. <paramref name="Days"/> has only those computed.</param>
/// <param name="Levels">Over all these days together. The passes are counted, not listed.</param>
public sealed record PeriodNoise(string PointId, int DaysAsked, IReadOnlyList<DayLevel> Days, NoiseIndicators Levels);

/// <summary>
/// Computes the noise of a past period with the model of the live map: the recorded tracks
/// (<see cref="PastTrafficService"/>), the weather of that time, and the stations of today.
/// </summary>
public sealed class PastNoiseService(
    TrackHistoryService history, PastTrafficService traffic, VirtualNoiseComputerService computer, PointsDataService points,
    INoiseDayStore saved, ILogger<PastNoiseService> log) : IDisposable
{
    /// <summary>
    /// Flights that started before the period are read whole, so that their altitudes do not
    /// depend on the period asked.
    /// </summary>
    private const int Earlier = 3 * 3600;
    private const int Slice   = 1800;
    private const int AroundNight = 900;

    private readonly MemoryCache _known = new(new MemoryCacheOptions { SizeLimit = 400 });
    /// <summary>What a visitor can ask for at any period is computed one at a time: a day takes a second or two of the whole processor.</summary>
    private readonly SemaphoreSlim _asked = new(1);

    /// <summary>
    /// Level of every station that this person may see, for each second. Null when the whole period has
    /// no traffic data. The public stations are computed once for everybody.
    /// </summary>
    public async Task<NoiseTimeline?> TimelineAsync(ActiveAirport airport, long fromUtc, int seconds, string? viewer, CancellationToken ct)
    {
        var seen = points.VisibleTo(viewer).ToLookup(p => p.IsPublic, p => p.Id);
        var all  = await TimelineAsync(airport, fromUtc, seconds, seen[true].ToList(), ct);
        if (all is null || !seen[false].Any()) return all;
        var own  = await TimelineAsync(airport, fromUtc, seconds, seen[false].ToList(), ct);
        return own is null ? all : all with { Points = [.. all.Points, .. own.Points] };
    }

    private Task<NoiseTimeline?> TimelineAsync(ActiveAirport airport, long fromUtc, int seconds, List<string> pointIds, CancellationToken ct)
        => CachedAsync((airport.Icao, "timeline", fromUtc, seconds, computer.PointsKey(pointIds)), async () =>
        {
            var (flights, period) = await ReadAsync(airport, fromUtc, fromUtc + seconds, ct);
            return (NoiseTimeline.From(Frames(flights, period, fromUtc, seconds, pointIds)), period.Gaps.Count == 0);
        });

    /// <summary>
    /// Level of a place that is not a station, such as an address, for each second. It is not saved. Null
    /// when the whole period has no traffic data.
    /// </summary>
    public Task<NoiseTimeline?> PlaceAsync(ActiveAirport airport, VirtualNoisePoint place, long fromUtc, int seconds, CancellationToken ct)
        => CachedAsync((airport.Icao, "place", place.Lat, place.Lon, place.GroundM, fromUtc, seconds), async () =>
        {
            var (flights, period) = await ReadAsync(airport, fromUtc, fromUtc + seconds, ct);
            return await InTurnAsync(() => Task.FromResult((NoiseTimeline.From(Frames(flights, period, fromUtc, seconds, [], place)), period.Gaps.Count == 0)), ct);
        });

    /// <summary>A whole day at a place that is not a station, as a station gives it. Kept a few hours in memory, never saved.</summary>
    public Task<StationNoise> PlaceDayAsync(ActiveAirport airport, VirtualNoisePoint place, DateOnly date, CancellationToken ct)
    {
        var (from, to) = TrackHistoryService.PeriodOf(airport, date);
        return CachedAsync((airport.Icao, "place-day", place.Lat, place.Lon, place.GroundM, from), async () =>
        {
            var noise = (await InTurnAsync(() => ComputeStationAsync(airport, place, from, to, ct, trial: true), ct)).Noise;
            return (noise, noise.Gaps.Count == 0);
        });
    }

    /// <summary>
    /// The flights of a short period seen from a place, each with the noise it alone made there. Kept nowhere.
    /// The flights are all there, heard or not; the passes are those that a station counts.
    /// </summary>
    public async Task<(IReadOnlyList<PastFlight> Flights, IReadOnlyList<NoisePass> Passes, IReadOnlyList<HistoryGap> Gaps)> PlacePassesAsync(
        ActiveAirport airport, VirtualNoisePoint place, long fromUtc, int seconds, CancellationToken ct)
    {
        var (flights, period) = await ReadAsync(airport, fromUtc, fromUtc + seconds, ct);
        var passes = await InTurnAsync(() =>
        {
            var heard = new NoisePassTracker();
            var ended = new List<NoisePass>();
            foreach (var frame in Frames(flights, period, fromUtc, seconds, [], place))
            {
                ended.AddRange(heard.Ended(frame.CapturedAtUtc).Select(p => p.Pass));
                foreach (var item in frame.Items.Where(i => i.HasData)) heard.Add(place.Id, place.Id, frame.CapturedAtUtc, item.Contributions ?? [], place.Settings);
            }
            ended.AddRange(heard.Ended(DateTime.MaxValue).Select(p => p.Pass));
            return Task.FromResult(ended);
        }, ct);
        return (flights, passes, period.Gaps);
    }

    /// <summary>One station over a day at most: every second, and what sums it up. Whole days of public stations are already computed.</summary>
    public async Task<StationNoise> StationAsync(ActiveAirport airport, VirtualNoisePoint point, long fromUtc, long toUtc, CancellationToken ct)
        => await CachedAsync((airport.Icao, point.Id, fromUtc, (int)(toUtc - fromUtc), point.Name + '|' + computer.PointsKey([point.Id])), async () =>
        {
            var value = await SavedAsync(airport, point, fromUtc, toUtc, ct) ?? (await InTurnAsync(() => ComputeStationAsync(airport, point, fromUtc, toUtc, ct), ct)).Noise;
            return (value, value.Gaps.Count == 0);
        });

    /// <summary>What the agent saved of a whole day. Null when it is not there: nothing is computed.</summary>
    public Task<StationNoise?> SavedDayAsync(ActiveAirport airport, VirtualNoisePoint point, DateOnly date, CancellationToken ct)
    {
        var (from, to) = TrackHistoryService.PeriodOf(airport, date);
        return SavedAsync(airport, point, from, to, ct);
    }

    private async Task<StationNoise?> SavedAsync(ActiveAirport airport, VirtualNoisePoint point, long fromUtc, long toUtc, CancellationToken ct)
    {
        var date = TrackHistoryService.DateAt(airport, DateTimeOffset.FromUnixTimeSeconds(fromUtc));
        if (!point.IsPublic || TrackHistoryService.PeriodOf(airport, date) != (fromUtc, toUtc)) return null;
        try
        {
            return await saved.ReadDetailAsync(points.SeriesOf(airport.Icao, point), date, ct) is { } data
                ? Unpack(data) with { PointId = point.Id, PointName = point.Name } : null;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            log.LogWarning(ex, "[PastNoise] The saved noise of {Point} cannot be read: it is computed again.", point.Id);
            return null;
        }
    }

    /// <summary>The last days of one station, up to yesterday. Empty for a private one: only the public ones are computed each morning.</summary>
    public Task<PeriodNoise> PeriodAsync(ActiveAirport airport, VirtualNoisePoint point, int days, CancellationToken ct)
    {
        var today = TrackHistoryService.DateAt(airport, history.Now);
        return CachedAsync((airport.Icao, "period", points.SeriesOf(airport.Icao, point), days, today), async () =>
        {
            var found = point.IsPublic
                ? (await saved.ReadDaysAsync(points.SeriesOf(airport.Icao, point), today.AddDays(-days), ct)).Where(d => d.Date < today).ToList() : [];
            var levels = NoiseIndicatorService.Compute(point.Id, airport, found.SelectMany(d => d.Hours).Select(h => new NoiseHourTotal(h.StartUtc, h.Energy, h.Seconds)));
            return (new PeriodNoise(point.Id, days, found.Select(d =>
            {
                var (from, to) = TrackHistoryService.PeriodOf(airport, d.Date);
                return new DayLevel(d.Date, d.Lden_dB, d.PassCount, Math.Round(d.Hours.Sum(h => h.Seconds) / (double)(to - from), 3));
            }).ToList(),
                // The zones are those of a year.
                levels with { Zone = levels.Partial ? null : levels.Zone, Durable = true, PassCount = found.Sum(d => d.PassCount) }), false);
        });
    }

    /// <summary>
    /// The nights that can be shown, from 23:00 to 07:00, and the one that starts this evening, or the last of them. The night
    /// that has just ended is never there: the flights are saved by UTC day. For a public station nothing is computed, only
    /// what the agent saved is read. A private point has its last night only, computed here.
    /// </summary>
    /// <param name="firstMorning">The oldest day this person can see. Their first night starts the evening before when <paramref name="eveningBefore"/>.</param>
    public async Task<StationNights> NightAsync(ActiveAirport airport, VirtualNoisePoint point, DateOnly? evening, DateOnly firstMorning, bool eveningBefore, CancellationToken ct)
    {
        var first  = eveningBefore ? firstMorning.AddDays(-1) : firstMorning;
        var nights = (await NightsAsync(airport, point, first, ct)).ToList();
        if ((evening ?? nights.Cast<DateOnly?>().FirstOrDefault()) is not { } asked || !nights.Contains(asked)) return new StationNights(nights, null);

        var night = await CachedAsync<NightNoise?>((airport.Icao, "night", points.SeriesOf(airport.Icao, point), asked), async () =>
        {
            var (from, to) = TrackHistoryService.NightOf(airport, asked);
            List<StationNoise?> parts = point.IsPublic
                ? [await SavedDayAsync(airport, point, asked, ct), await SavedDayAsync(airport, point, asked.AddDays(1), ct)]
                // A little more on both sides: an aircraft counts at its loudest second, which may be outside.
                : [await StationAsync(airport, point, from - AroundNight, to + AroundNight, ct)];
            var found = parts.OfType<StationNoise>().ToList();
            if (found.Count < parts.Count) return (null, false);
            var value = NoiseEvents.Night(asked, from, to, found, point.Settings.PassLevelDb);
            return (value, value.Gaps.Count == 0);
        });
        return new StationNights(nights, night);
    }

    private async Task<IReadOnlyList<DateOnly>> NightsAsync(ActiveAirport airport, VirtualNoisePoint point, DateOnly first, CancellationToken ct)
    {
        var today = TrackHistoryService.DateAt(airport, history.Now);
        if (!point.IsPublic)
        {
            for (var day = today.AddDays(-2); day >= first; day = day.AddDays(-1))
                if (await history.IsSavedAsync(airport, day, ct) && await history.IsSavedAsync(airport, day.AddDays(1), ct)) return [day];
            return [];
        }
        var series = points.SeriesOf(airport.Icao, point);
        return await CachedAsync((airport.Icao, "nights", series, first, today), async () =>
        {
            var days = (await saved.ReadDaysAsync(series, first, ct)).Where(d => d.Source == CosmosTrackStore.Version && d.Date < today).Select(d => d.Date).ToHashSet();
            return ((IReadOnlyList<DateOnly>)days.Where(d => days.Contains(d.AddDays(1))).OrderDescending().ToList(), false);
        });
    }

    /// <summary>One station with settings that are not its own. Only kept in memory.</summary>
    public Task<StationNoise> TrialAsync(ActiveAirport airport, VirtualNoisePoint point, long fromUtc, long toUtc, CancellationToken ct)
        => CachedAsync((airport.Icao, "trial", points.SeriesOf(airport.Icao, point), fromUtc, toUtc), async () =>
        {
            var noise = (await ComputeStationAsync(airport, point, fromUtc, toUtc, ct, trial: true)).Noise;
            return (noise, noise.Gaps.Count == 0);
        });

    /// <summary>Never from the cache nor from the store.</summary>
    /// <param name="trial">With the settings given, not those of the station that has this name.</param>
    public async Task<(StationNoise Noise, IReadOnlyCollection<NoiseHourTotal> Hours)> ComputeStationAsync(
        ActiveAirport airport, VirtualNoisePoint point, long fromUtc, long toUtc, CancellationToken ct, bool trial = false)
    {
        var (flights, period) = await ReadAsync(airport, fromUtc, toUtc, ct);
        var (runs, hours, passes) = (new List<NoiseRun>(), new Dictionary<DateTime, NoiseHourTotal>(), new NoisePassTracker());
        var heard = new List<NoisePass>();
        for (var from = fromUtc; from < toUtc; from += Slice)
        {
            ct.ThrowIfCancellationRequested();
            foreach (var frame in Frames(flights, period, from, (int)Math.Min(Slice, toUtc - from), trial ? [] : [point.Id], trial ? point : null))
            {
                var utc    = frame.CapturedAtUtc;
                var second = (int)((utc - DateTime.UnixEpoch).TotalSeconds - fromUtc);
                var item   = frame.Items.FirstOrDefault(i => i.HasData);
                var hour   = utc.Date.AddHours(utc.Hour);
                var total  = hours.GetValueOrDefault(hour);
                hours[hour] = new NoiseHourTotal(hour, total.Energy + (item is null ? 0 : Math.Pow(10, item.LpTotal_dB / 10)), total.Seconds + 1);
                if (item is null) continue;

                if (runs.Count == 0 || runs[^1].First + runs[^1].Lp_dB.Count != second) runs.Add(new NoiseRun(second, []));
                runs[^1].Lp_dB.Add(Math.Round(item.LpTotal_dB, 1));
                // Before the next one: an aircraft that comes back later makes another pass.
                heard.AddRange(passes.Ended(utc).Select(p => p.Pass));
                passes.Add(point.Id, point.Id, utc, item.Contributions ?? [], point.Settings);
            }
        }
        heard.AddRange(passes.Ended(DateTime.MaxValue).Select(p => p.Pass));
        heard.Sort((a, b) => a.LoudestUtc.CompareTo(b.LoudestUtc));
        // The zones are those of a year: a single day is in none.
        var levels = NoiseIndicatorService.Compute(point.Id, airport, hours.Values) with { Zone = null, PassCount = heard.Count, Passes = heard };
        var gaps   = period.Gaps.Select(g => new HistoryGap(Math.Max(g.FromUtc, fromUtc), Math.Min(g.ToUtc, toUtc))).ToList();
        return (new StationNoise(point.Id, point.Name, fromUtc, toUtc, runs, gaps, levels), hours.Values);
    }

    /// <summary>Days were computed again.</summary>
    public void Forget() => _known.Clear();

    public static byte[] Pack(StationNoise noise)
    {
        using var packed = new MemoryStream();
        using (var brotli = new BrotliStream(packed, CompressionLevel.Optimal)) JsonSerializer.Serialize(brotli, noise);
        return packed.ToArray();
    }

    public static StationNoise Unpack(byte[] data)
    {
        using var brotli = new BrotliStream(new MemoryStream(data), CompressionMode.Decompress);
        return JsonSerializer.Deserialize<StationNoise>(brotli)!;
    }

    /// <summary>
    /// The stations that one flight made react (a pass for each of them: 45 dB(A) by default), in the
    /// order it reached them.
    /// </summary>
    public async Task<IReadOnlyList<FlightNoise>> FlightAsync(ActiveAirport airport, FlightTrack track, string? viewer, CancellationToken ct)
    {
        var seen   = points.VisibleTo(viewer).Where(p => p.Enabled).ToDictionary(p => p.Id);
        var passes = await CachedAsync((airport.Icao, "flight", track.Icao24, track.StartUtc, computer.PointsKey(seen.Keys.ToList())), async () =>
        {
            var (frames, complete) = await FramesOfAsync(airport, track, seen.Keys, null, ct);
            var heard = new NoisePassTracker();
            var ended = new List<(string Point, NoisePass Pass)>();
            foreach (var frame in frames)
            {
                ended.AddRange(heard.Ended(frame.CapturedAtUtc));
                foreach (var item in frame.Items.Where(i => i.HasData)) heard.Add(item.PointId, item.PointId, frame.CapturedAtUtc, item.Contributions ?? [], item.Settings);
            }
            ended.AddRange(heard.Ended(DateTime.MaxValue));
            return (ended.OrderBy(e => e.Pass.StartUtc).ThenBy(e => e.Pass.LoudestUtc).ToList(), complete);
        });
        return passes.Select(e => new FlightNoise(e.Point, seen[e.Point].Name, Unix(e.Pass.StartUtc), Unix(e.Pass.LoudestUtc),
            Unix(e.Pass.StartUtc) + e.Pass.DurationSeconds, e.Pass.Lmax_dB, e.Pass.Sel_dB, e.Pass.Distance_m)).ToList();
    }

    /// <summary>
    /// The level that one flight alone makes at a place that is not a station, such as an address, for each second it is heard there.
    /// Kept a few hours in memory, never saved.
    /// </summary>
    public Task<FlightAtPlace> FlightAtAsync(ActiveAirport airport, VirtualNoisePoint place, FlightTrack track, CancellationToken ct)
        => CachedAsync((airport.Icao, "flight-at", place.Lat, place.Lon, place.GroundM, track.Icao24, track.StartUtc), async () =>
        {
            var (frames, complete) = await FramesOfAsync(airport, track, [], place, ct);
            return await InTurnAsync(() =>
            {
                var runs = new List<NoiseRun>();
                foreach (var frame in frames)
                {
                    if (frame.Items.FirstOrDefault(i => i.HasData) is not { } item) continue;
                    var second = (int)(Unix(frame.CapturedAtUtc) - track.StartUtc);
                    if (runs.Count == 0 || runs[^1].First + runs[^1].Lp_dB.Count != second) runs.Add(new NoiseRun(second, []));
                    runs[^1].Lp_dB.Add(Math.Round(item.LpTotal_dB, 1));
                }
                return Task.FromResult((new FlightAtPlace(track.StartUtc, Math.Round(place.GroundM ?? computer.GroundElevation_m(place.Lat, place.Lon), 1), runs), complete));
            }, ct);
        });

    /// <summary>Every second of one flight alone, its estimated ends included. Computed as they are read.</summary>
    private async Task<(IEnumerable<NoiseFrame> Frames, bool Complete)> FramesOfAsync(
        ActiveAirport airport, FlightTrack track, IReadOnlyCollection<string> pointIds, VirtualNoisePoint? place, CancellationToken ct)
    {
        var (flights, period) = await ReadAsync(airport, track.StartUtc, track.EndUtc, ct);
        var flight = flights.First(f => f.Track.Icao24 == track.Icao24 && f.Track.StartUtc <= track.StartUtc && f.Track.EndUtc >= track.EndUtc);
        return (Each(), period.Gaps.Count == 0);

        IEnumerable<NoiseFrame> Each()
        {
            if (flight.Points.Count == 0) yield break;
            var (first, last) = (Unix(flight.Points[0].TimestampUtc), Unix(flight.Points[^1].TimestampUtc) + 1);
            for (var from = first; from < last; from += Slice)
            {
                ct.ThrowIfCancellationRequested();
                foreach (var frame in Frames([flight], period, from, (int)Math.Min(Slice, last - from), pointIds, place)) yield return frame;
            }
        }
    }

    /// <summary>One aircraft at one instant, with the weather of that time. Null when it is not there.</summary>
    public async Task<(AircraftState State, Acoustics.Meteo Weather)?> AircraftAsync(ActiveAirport airport, string icao24, long utc, CancellationToken ct)
    {
        var (flights, period) = await ReadAsync(airport, utc, utc + 1, ct);
        return flights.Where(f => f.Track.Icao24.Equals(icao24, StringComparison.OrdinalIgnoreCase))
            .Select(f => traffic.At(f, Time(utc))).FirstOrDefault(s => s is not null) is { } state
            ? (state, PastWeather.At(period.Weather, Time(utc))) : null;
    }

    private async Task<(List<PastFlight> Flights, HistoryPeriod Period)> ReadAsync(ActiveAirport airport, long fromUtc, long toUtc, CancellationToken ct)
    {
        // The estimated ends of a flight go beyond its record.
        const int around = 240;
        var wide = await history.ReadAsync(airport, fromUtc - Earlier, toUtc + around, ct);
        var gaps = wide.Gaps.Where(g => g.ToUtc > fromUtc && g.FromUtc < toUtc).ToList();
        return (wide.Tracks.Where(t => t.EndUtc > fromUtc - around).Select(t => traffic.Of(t, wide.Weather)).ToList(), wide with { Gaps = gaps });
    }

    private IReadOnlyList<NoiseFrame> Frames(List<PastFlight> flights, HistoryPeriod period, long fromUtc, int seconds, IReadOnlyCollection<string> pointIds, VirtualNoisePoint? place = null)
    {
        var (first, last) = (Time(fromUtc), Time(fromUtc + seconds));
        var aircraft = traffic.EachSecond(
            flights.Where(f => f.Points.Count > 0 && f.Points[0].TimestampUtc < last && f.Points[^1].TimestampUtc >= first), first, seconds, computer.ReachOf(place is null ? pointIds : null, place));
        return computer.Compute(Enumerable.Range(0, seconds)
            .Where(s => !period.Gaps.Any(g => fromUtc + s >= g.FromUtc && fromUtc + s < g.ToUtc))
            .Select(s => (first.AddSeconds(s), aircraft[s])).ToList(), Weather(period), pointIds, place);
    }

    private static Func<DateTime, Acoustics.Meteo> Weather(HistoryPeriod period)
    {
        // Read once per report, not once per second.
        var read = period.Weather.Select(w => (w.Utc, Meteo: PastWeather.Read(w.Metar))).ToList();
        var none = new Acoustics.Meteo();
        return utc => read.Count == 0 ? none : read.LastOrDefault(w => w.Utc <= utc) is { Meteo: { } meteo } ? meteo : read[0].Meteo;
    }

    private async Task<T> InTurnAsync<T>(Func<Task<T>> compute, CancellationToken ct)
    {
        await _asked.WaitAsync(ct);
        try { return await compute(); } finally { _asked.Release(); }
    }

    /// <summary>A past day does not change once it is complete.</summary>
    private async Task<T> CachedAsync<T>(object key, Func<Task<(T Value, bool Complete)>> compute)
    {
        if (_known.TryGetValue(key, out T? known)) return known!;
        var (value, complete) = await compute();
        return _known.Set(key, value, new MemoryCacheEntryOptions
        {
            Size = 1, AbsoluteExpirationRelativeToNow = complete ? TimeSpan.FromHours(6) : TimeSpan.FromMinutes(5),
        });
    }

    private static long Unix(DateTime utc) => (long)Math.Floor((utc - DateTime.UnixEpoch).TotalSeconds);
    private static DateTime Time(long utc) => DateTimeOffset.FromUnixTimeSeconds(utc).UtcDateTime;

    public void Dispose() { _known.Dispose(); _asked.Dispose(); }
}

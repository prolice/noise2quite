using Microsoft.Extensions.Caching.Memory;
using Noise2Quite.Api.Models;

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

/// <summary>
/// Computes the noise of a past period with the model of the live map: the recorded tracks
/// (<see cref="PastTrafficService"/>), the weather of that time, and the stations of today.
/// </summary>
public sealed class PastNoiseService(TrackHistoryService history, PastTrafficService traffic, VirtualNoiseComputerService computer, PointsDataService points) : IDisposable
{
    /// <summary>
    /// Flights that started before the period are read whole, so that their altitudes do not
    /// depend on the period asked.
    /// </summary>
    private const int Earlier = 3 * 3600;
    private const int Slice   = 1800;

    private readonly MemoryCache _known = new(new MemoryCacheOptions { SizeLimit = 400 });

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

    /// <summary>One station over a day at most: every second, and what sums it up.</summary>
    public async Task<StationNoise> StationAsync(ActiveAirport airport, VirtualNoisePoint point, long fromUtc, long toUtc, CancellationToken ct)
        => await CachedAsync((airport.Icao, point.Id, fromUtc, (int)(toUtc - fromUtc), point.Name + '|' + computer.PointsKey([point.Id])), async () =>
        {
            var (flights, period) = await ReadAsync(airport, fromUtc, toUtc, ct);
            var (runs, hours, passes) = (new List<NoiseRun>(), new Dictionary<DateTime, NoiseHourTotal>(), new NoisePassTracker());
            var heard = new List<NoisePass>();
            for (var from = fromUtc; from < toUtc; from += Slice)
            {
                ct.ThrowIfCancellationRequested();
                foreach (var frame in Frames(flights, period, from, (int)Math.Min(Slice, toUtc - from), [point.Id]))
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
                    passes.Add(point.Id, point.Id, utc, item.Contributions ?? []);
                }
            }
            heard.AddRange(passes.Ended(DateTime.MaxValue).Select(p => p.Pass));
            heard.Sort((a, b) => a.LoudestUtc.CompareTo(b.LoudestUtc));
            // The zones are those of a year: a single day is in none.
            var levels = NoiseIndicatorService.Compute(point.Id, airport, hours.Values) with { Zone = null, PassCount = heard.Count, Passes = heard };
            var gaps   = period.Gaps.Select(g => new HistoryGap(Math.Max(g.FromUtc, fromUtc), Math.Min(g.ToUtc, toUtc))).ToList();
            return (new StationNoise(point.Id, point.Name, fromUtc, toUtc, runs, gaps, levels), period.Gaps.Count == 0);
        });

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

    private IReadOnlyList<NoiseFrame> Frames(List<PastFlight> flights, HistoryPeriod period, long fromUtc, int seconds, IReadOnlyCollection<string> pointIds)
    {
        var (first, last) = (Time(fromUtc), Time(fromUtc + seconds));
        var aircraft = traffic.EachSecond(
            flights.Where(f => f.Points.Count > 0 && f.Points[0].TimestampUtc < last && f.Points[^1].TimestampUtc >= first), first, seconds);
        return computer.Compute(Enumerable.Range(0, seconds)
            .Where(s => !period.Gaps.Any(g => fromUtc + s >= g.FromUtc && fromUtc + s < g.ToUtc))
            .Select(s => (first.AddSeconds(s), aircraft[s])).ToList(), Weather(period), pointIds);
    }

    private static Func<DateTime, Acoustics.Meteo> Weather(HistoryPeriod period)
    {
        // Read once per report, not once per second.
        var read = period.Weather.Select(w => (w.Utc, Meteo: PastWeather.Read(w.Metar))).ToList();
        var none = new Acoustics.Meteo();
        return utc => read.Count == 0 ? none : read.LastOrDefault(w => w.Utc <= utc) is { Meteo: { } meteo } ? meteo : read[0].Meteo;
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

    private static DateTime Time(long utc) => DateTimeOffset.FromUnixTimeSeconds(utc).UtcDateTime;

    public void Dispose() => _known.Dispose();
}

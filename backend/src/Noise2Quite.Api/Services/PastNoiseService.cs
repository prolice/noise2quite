using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Computes the noise of a past period with the model of the live map: the recorded tracks
/// (<see cref="PastTrafficService"/>), the weather of that time, and the stations of today.
/// </summary>
public sealed class PastNoiseService(TrackHistoryService history, PastTrafficService traffic, VirtualNoiseComputerService computer) : IDisposable
{
    /// <summary>
    /// Flights that started before the period are read whole, so that their altitudes do not
    /// depend on the period asked.
    /// </summary>
    private const int Earlier = 3 * 3600;
    private const int Slice   = 1800;

    private readonly MemoryCache _known = new(new MemoryCacheOptions { SizeLimit = 400 });

    /// <summary>Level of every station for each second, null when the whole period has no traffic data.</summary>
    public Task<NoiseTimeline?> TimelineAsync(ActiveAirport airport, long fromUtc, int seconds, CancellationToken ct)
        => CachedAsync((airport.Icao, "timeline", fromUtc, seconds, computer.PointsKey()), async () =>
        {
            var (flights, period) = await ReadAsync(airport, fromUtc, fromUtc + seconds, ct);
            return (NoiseTimeline.From(Frames(flights, period, fromUtc, seconds, null)), period.Gaps.Count == 0);
        });

    /// <summary>One station over a period of 24 hours at most, like its history in Live.</summary>
    public async Task<(IReadOnlyList<NoiseHistoryStep> Steps, NoiseStatistics Statistics)> HistoryAsync(
        ActiveAirport airport, string pointId, long fromUtc, long toUtc, int resolution, CancellationToken ct)
        => await CachedAsync((airport.Icao, $"{pointId} {resolution}", fromUtc, (int)(toUtc - fromUtc), computer.PointsKey()), async () =>
        {
            var (flights, period) = await ReadAsync(airport, fromUtc, toUtc, ct);
            var levels = new NoiseHistoryService(NullLogger<NoiseHistoryService>.Instance);
            for (var from = fromUtc; from < toUtc; from += Slice)
            {
                ct.ThrowIfCancellationRequested();
                foreach (var frame in Frames(flights, period, from, (int)Math.Min(Slice, toUtc - from), pointId)) levels.PushFrame(frame);
            }
            return (levels.GetHistory(pointId, Time(fromUtc), Time(toUtc - 1), resolution), period.Gaps.Count == 0);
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

    private IReadOnlyList<NoiseFrame> Frames(List<PastFlight> flights, HistoryPeriod period, long fromUtc, int seconds, string? pointId)
    {
        var (first, last) = (Time(fromUtc), Time(fromUtc + seconds));
        var aircraft = traffic.EachSecond(
            flights.Where(f => f.Points.Count > 0 && f.Points[0].TimestampUtc < last && f.Points[^1].TimestampUtc >= first), first, seconds);
        return computer.Compute(Enumerable.Range(0, seconds)
            .Where(s => !period.Gaps.Any(g => fromUtc + s >= g.FromUtc && fromUtc + s < g.ToUtc))
            .Select(s => (first.AddSeconds(s), aircraft[s])).ToList(), Weather(period), pointId);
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

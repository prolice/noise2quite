using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>Computes the noise of each past day at every public station. Run each morning by Noise2Quite.TrackAgent.</summary>
public sealed class NoiseRecorder(
    TrackHistoryService history, PastNoiseService noise, PointsDataService points, Airports airports,
    INoiseDayStore store, ILogger<NoiseRecorder> log)
{
    /// <summary>
    /// Saves the days that are not in the store, or all of them <paramref name="again"/>.
    /// A day that fails does not stop the others.
    /// </summary>
    /// <param name="days">Days at the airport, in the order to compute them.</param>
    /// <param name="pointIds">Only these stations.</param>
    /// <returns>Number of days of a station that were computed.</returns>
    public async Task<int> SaveAsync(IReadOnlyList<DateOnly> days, bool again, IReadOnlyList<string>? pointIds, IRunProgress? progress, CancellationToken ct)
    {
        var airport  = airports.Current;
        var stations = points.GetAllRaw().Where(p => p is { Enabled: true, IsPublic: true }).ToList();
        if (days.Count == 0) return 0;
        if (stations.Count == 0 && pointIds is null)
        {
            log.LogInformation("[Noise] {Airport} has no station yet.", airport.Icao);
            return 0;
        }
        var asked    = stations.Where(p => pointIds is null || pointIds.Contains(p.Id, StringComparer.OrdinalIgnoreCase)).ToList();
        if (asked.Count == 0) throw new InvalidOperationException($"No public station {string.Join(", ", pointIds!)}.");
        var first = days.Min();
        var known = new Dictionary<string, HashSet<DateOnly>>();
        foreach (var series in stations.Select(p => points.SeriesOf(airport.Icao, p)))
            known[series] = (await store.ReadDaysAsync(series, first, ct)).Where(d => d.Source == CosmosTrackStore.Version).Select(d => d.Date).ToHashSet();
        var linked = (await store.ReadLinksAsync(airport.Icao, first, ct)).Where(l => l.Source == CosmosTrackStore.Version).ToDictionary(l => l.Date, l => l.Stations);

        var plan = new List<(DateOnly Date, List<VirtualNoisePoint> Missing)>();
        foreach (var date in days)
        {
            var missing = asked.Where(p => again || !known[points.SeriesOf(airport.Icao, p)].Contains(date)).ToList();
            if (missing.Count > 0 || linked.GetValueOrDefault(date) != stations.Count) plan.Add((date, missing));
        }
        progress?.Plan(plan.Count);

        var (saved, errors) = (0, new List<Exception>());
        foreach (var (date, missing) in plan)
        {
            progress?.Start(missing.Count > 0 ? RunKind.Noise : RunKind.Links, date, airport.Icao);
            try
            {
                if (!await history.IsSavedAsync(airport, date, ct))
                {
                    log.LogWarning("[Noise] The flights of {Date:yyyy-MM-dd} are not all saved.", date);
                    progress?.End(RunState.Skipped, 0, "The flights are not all saved.");
                    continue;
                }
                var (from, to) = TrackHistoryService.PeriodOf(airport, date);
                foreach (var point in missing)
                {
                    var (day, hours) = await noise.ComputeStationAsync(airport, point, from, to, ct);
                    await store.SaveAsync(points.SeriesOf(airport.Icao, point), new NoiseDay(date, CosmosTrackStore.Version,
                        hours.Select(h => new NoiseHourSum(h.StartUtc, h.Energy, h.Seconds)).ToList(), day.Levels.Lden_dB, day.Levels.PassCount),
                        PastNoiseService.Pack(day), ct);
                    saved++;
                }
                await SaveLinksAsync(airport, date, stations, ct);
                if (missing.Count > 0) log.LogInformation("[Noise] {Date:yyyy-MM-dd}: {Count} station(s) computed.", date, missing.Count);
                else log.LogInformation("[Noise] {Date:yyyy-MM-dd}: noise linked to the aircraft.", date);
                progress?.End(RunState.Done, missing.Count > 0 ? missing.Count : stations.Count);
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                log.LogError(ex, "[Noise] {Date:yyyy-MM-dd} failed; the next run tries again.", date);
                progress?.End(RunState.Failed, 0, ex.Message);
                errors.Add(ex);
            }
        }
        if (errors.Count > 0) throw new AggregateException($"The noise of {errors.Count} day(s) failed.", errors);
        return saved;
    }

    /// <summary>The seconds already saved stay as long as their tracks.</summary>
    public async Task<int> KeepAsync(DateOnly from, CancellationToken ct)
    {
        var changed = 0;
        foreach (var point in points.GetAllRaw().Where(p => p is { Enabled: true, IsPublic: true }).ToList())
            changed += await store.KeepAsync(points.SeriesOf(airports.Current.Icao, point), from, ct);
        return changed;
    }

    private async Task SaveLinksAsync(ActiveAirport airport, DateOnly date, List<VirtualNoisePoint> stations, CancellationToken ct)
    {
        var (from, to) = TrackHistoryService.PeriodOf(airport, date);
        var days = new List<StationNoise>();
        foreach (var point in stations)
            if (await store.ReadDetailAsync(points.SeriesOf(airport.Icao, point), date, ct) is { } detail) days.Add(PastNoiseService.Unpack(detail));
        var flights = (await history.ReadAsync(airport, from, to, ct)).Tracks;
        await store.SaveLinksAsync(airport.Icao, NoiseLinks.Of(date, airport, flights, days), ct);
    }
}

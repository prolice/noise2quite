using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>Computes once the noise of each past day at every public station. Run each morning by Noise2Quite.TrackAgent.</summary>
public sealed class NoiseRecorder(
    TrackHistoryService history, PastNoiseService noise, PointsDataService points, AirportSwitchService airports,
    INoiseDayStore store, ILogger<NoiseRecorder> log)
{
    /// <summary>Saves the days that are not in the store, the latest first. A day that fails does not stop the others.</summary>
    /// <returns>Number of days of a station that were computed.</returns>
    public async Task<int> SaveMissingAsync(int days, CancellationToken ct)
    {
        var airport = airports.Current;
        var today   = TrackHistoryService.DateAt(airport, history.Now);
        var known   = new Dictionary<string, HashSet<DateOnly>>();
        var asked   = points.GetAllRaw().Where(p => p is { Enabled: true, IsPublic: true }).ToList();
        foreach (var series in asked.Select(p => points.SeriesOf(airport.Icao, p)))
            known[series] = (await store.ReadDaysAsync(series, today.AddDays(-days), ct))
                .Where(d => d.Source == CosmosTrackStore.Version).Select(d => d.Date).ToHashSet();

        var (saved, errors) = (0, new List<Exception>());
        for (var back = 1; back <= days; back++)
        {
            var date = today.AddDays(-back);
            try
            {
                var missing = asked.Where(p => !known[points.SeriesOf(airport.Icao, p)].Contains(date)).ToList();
                if (missing.Count == 0) continue;
                if (!await history.IsSavedAsync(airport, date, ct))
                {
                    log.LogWarning("[Noise] The flights of {Date:yyyy-MM-dd} are not all saved.", date);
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
                log.LogInformation("[Noise] {Date:yyyy-MM-dd}: {Count} stations.", date, missing.Count);
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                log.LogError(ex, "[Noise] {Date:yyyy-MM-dd} failed; the next run tries again.", date);
                errors.Add(ex);
            }
        }
        if (errors.Count > 0) throw new AggregateException($"The noise of {errors.Count} day(s) failed.", errors);
        return saved;
    }
}

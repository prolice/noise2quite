using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>One run of the agent: the flights, then their noise, then what links the two. Everything goes to the journal of the runs.</summary>
/// <param name="recorded">Asks the site which airports are recorded at night, with their stations.</param>
public sealed class NightRunner(
    TrackRecorder recorder, ITrackStore store, TrackHistoryService history, NoiseRecorder noise, Airports airports,
    IRunStore runs, ILogger<NightRunner> log, Func<CancellationToken, Task<IReadOnlyList<ActiveAirport>>> recorded)
{
    /// <summary>Every missing day of the last <paramref name="keepDays"/> at each airport recorded, or what an administrator asked.</summary>
    /// <returns>False when something failed: the journal says what.</returns>
    public async Task<bool> RunAsync(RunRequest? request, int keepDays, CancellationToken ct)
    {
        await using var journal = new RunLog(runs, request);
        var failed = false;
        try
        {
            log.LogInformation("[Run] {What}", request is null ? "Every missing day."
                : $"Asked: {request.From:yyyy-MM-dd} to {request.To:yyyy-MM-dd}, {(request.OnlyMissing ? "what is missing" : request.Flights ? "flights and noise" : "noise")}{(request.PointId is { } id ? $" of {id}" : "")}.");
            // The site can sleep: the flights of the first airport, which take the longest, do not wait for it.
            IReadOnlyList<ActiveAirport>? known = null;
            await TryAsync(async () => known = await recorded(ct), ct);
            List<ActiveAirport> Asked(IReadOnlyList<ActiveAirport> all)
                => request is null ? [.. all] : [.. all.Where(a => a.Icao.Equals(request.Airport ?? Airports.DefaultIcao, StringComparison.OrdinalIgnoreCase))];
            var here = Asked(known ?? [airports.Default]);
            if (known is not null && here.Count == 0) log.LogWarning("[Run] No airport to record: see the page Airports.");
            else log.LogInformation("[Run] Airports: {Airports}.", string.Join(", ", here.Select(a => a.Icao)));
            var places = here.Select(a => new TrackedAirport(a.Icao, a.Lat, a.Lon, a.ElevationM)).ToList();
            var today = DateOnly.FromDateTime(DateTime.UtcNow);
            failed |= !await TryAsync(() => request is null
                ? recorder.SaveAsync(store, places, Days(today.AddDays(-keepDays), today.AddDays(-1)), again: false, journal, ct)
                // A day at the airport starts in the UTC day before.
                : request.OnlyMissing ? recorder.SaveAsync(store, places, Days(request.From.AddDays(-1), request.To), again: false, journal, ct)
                : request.Flights ? recorder.SaveAsync(store, places, Days(request.From, request.To), again: true, journal, ct)
                : Task.CompletedTask, ct);
            history.Forget();

            if (known is null) failed |= !await TryAsync(async () => here = Asked(known = await recorded(ct)), ct);
            if (known is not null) foreach (var airport in here) failed |= !await TryAsync(async () =>
            {
                using var at = airports.Use(airport);
                var date = TrackHistoryService.DateAt(airport, history.Now);
                // Flights read again change the noise of the next day too, which starts in their UTC day.
                var last = request is null ? date.AddDays(-1) : request.Flights && request.To.AddDays(1) < date ? request.To.AddDays(1) : request.To;
                await noise.SaveAsync(request?.From ?? date.AddDays(1 - keepDays), last, again: request is { OnlyMissing: false }, request?.PointId, journal, ct);
            }, ct);
            log.LogInformation("[Run] {End}", failed ? "Ended with errors." : journal.Waits ? "Some days are still missing: the next run looks for them again." : "Everything is there.");
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { failed = true; journal.Add("Warning", "Stopped by Azure before the end."); throw; }
        finally { await journal.CloseAsync(failed); }
        return !failed;
    }

    private async Task<bool> TryAsync(Func<Task> work, CancellationToken ct)
    {
        try { await work(); return true; }
        catch (AggregateException) when (!ct.IsCancellationRequested) { return false; }   // each day has said why
        catch (Exception ex) when (!ct.IsCancellationRequested) { log.LogError(ex, "[Run] Failed."); return false; }
    }

    private static IEnumerable<DateOnly> Days(DateOnly from, DateOnly to)
    {
        for (var day = to; day >= from; day = day.AddDays(-1)) yield return day;
    }
}

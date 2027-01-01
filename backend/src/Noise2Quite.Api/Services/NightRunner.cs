using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>One run of the agent: the flights, then their noise, then what links the two. Everything goes to the journal of the runs.</summary>
/// <param name="recorded">Asks the site which airports are recorded at night, with their stations.</param>
/// <param name="looks">Told which airports to look at during the day.</param>
public sealed class NightRunner(
    TrackRecorder recorder, ITrackStore store, TrackHistoryService history, NoiseRecorder noise, Airports airports,
    IRunStore runs, ILogger<NightRunner> log, Func<CancellationToken, Task<IReadOnlyList<ActiveAirport>>> recorded,
    ILookStore? looks = null)
{
    /// <summary>Every missing day of those kept (<see cref="KeptDays"/>) at each airport recorded, or what an administrator asked.</summary>
    /// <returns>False when something failed: the journal says what.</returns>
    public async Task<bool> RunAsync(RunRequest? request, CancellationToken ct)
    {
        await using var journal = new RunLog(runs, request);
        var failed = false;
        try
        {
            log.LogInformation("[Run] {What}", request is null ? "Every missing day."
                : $"Asked: {request.From:yyyy-MM-dd} to {request.To:yyyy-MM-dd}, {(request.OnlyMissing ? "what is missing" : request.Flights ? "flights and noise" : "noise")}{(request.Stations() is { } ids ? $" of {string.Join(", ", ids)}" : "")}.");
            // The site can sleep: the flights of the first airport, which take the longest, do not wait for it.
            IReadOnlyList<ActiveAirport>? known = null;
            await TryAsync(async () => known = await recorded(ct), ct);
            List<ActiveAirport> Asked(IReadOnlyList<ActiveAirport> all)
                => request is null ? [.. all] : [.. all.Where(a => a.Icao.Equals(request.Airport ?? Airports.DefaultIcao, StringComparison.OrdinalIgnoreCase))];
            var here = Asked(known ?? [airports.Default]);
            if (known is not null && here.Count == 0) log.LogWarning("[Run] No airport to record: see the page Airports.");
            else log.LogInformation("[Run] Airports: {Airports}.", string.Join(", ", here.Select(a => a.Icao)));
            var places = here.Select(a => new TrackedAirport(a.Icao, a.Lat, a.Lon, a.ElevationM)).ToList();
            if (request is null && known is not null && looks is not null) await TryAsync(() => looks.SaveAirportsAsync(places, ct), ct);
            var today = DateOnly.FromDateTime(DateTime.UtcNow);
            if (request is null) failed |= !await TryAsync(() => KeepFlightsAsync(places, today, ct), ct);
            failed |= !await TryAsync(() => request is null
                ? recorder.SaveAsync(store, places, WithDayBefore(Past(today)), again: false, journal, ct)
                // A day at the airport starts in the UTC day before.
                : request.OnlyMissing ? recorder.SaveAsync(store, places, WithDayBefore(request.AllDays()), again: false, journal, ct)
                : request.Flights ? recorder.SaveAsync(store, places, request.AllDays(), again: true, journal, ct)
                : Task.CompletedTask, ct);
            // The days asked are read again, whatever is saved; the one before only when it is missing: without it their noise cannot be computed.
            if (request is { Flights: true, OnlyMissing: false })
                failed |= !await TryAsync(() => recorder.SaveAsync(store, places, WithDayBefore(request.AllDays()).Except(request.AllDays()), again: false, journal, ct), ct);
            history.Forget();

            if (known is null) failed |= !await TryAsync(async () => here = Asked(known = await recorded(ct)), ct);
            if (known is not null) foreach (var airport in here) failed |= !await TryAsync(async () =>
            {
                using var at = airports.Use(airport);
                var date = TrackHistoryService.DateAt(airport, history.Now);
                if (request is null) await noise.KeepAsync(KeptDays.First(date), ct);
                // Flights read again change the noise of the next day too, which starts in their UTC day.
                var days = request is null ? Past(date) : !request.Flights ? request.AllDays()
                    : request.AllDays().SelectMany(d => new[] { d.AddDays(1), d }).Where(d => d < date).Distinct().OrderDescending().ToList();
                await noise.SaveAsync(days, again: request is { OnlyMissing: false }, request?.Stations(), journal, ct);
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

    /// <summary>The days kept, the latest first.</summary>
    private static IReadOnlyList<DateOnly> Past(DateOnly today) => Enumerable.Range(1, KeptDays.Back(today)).Select(back => today.AddDays(-back)).ToList();

    private static IEnumerable<DateOnly> WithDayBefore(IReadOnlyList<DateOnly> days) => days.SelectMany(d => new[] { d, d.AddDays(-1) }).Distinct().OrderDescending();

    private async Task KeepFlightsAsync(IReadOnlyList<TrackedAirport> places, DateOnly today, CancellationToken ct)
    {
        foreach (var place in places)
            foreach (var day in WithDayBefore(Past(today)))
                if (await store.KeepAsync(place.Icao, day, ct)) log.LogInformation("[Tracks] {Airport}: {Day:yyyy-MM-dd} is kept until the end of next month.", place.Icao, day);
    }
}

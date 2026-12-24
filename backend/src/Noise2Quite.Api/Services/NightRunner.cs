using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>One run of the agent: the flights, then their noise, then what links the two. Everything goes to the journal of the runs.</summary>
/// <param name="stations">Asks the site for its stations, before their noise.</param>
public sealed class NightRunner(
    TrackRecorder recorder, ITrackStore store, TrackHistoryService history, NoiseRecorder noise, AirportSwitchService airports,
    IRunStore runs, ILogger<NightRunner> log, Func<CancellationToken, Task> stations)
{
    /// <summary>Every missing day of the last <paramref name="keepDays"/>, or what an administrator asked.</summary>
    /// <returns>False when something failed: the journal says what.</returns>
    public async Task<bool> RunAsync(RunRequest? request, int keepDays, CancellationToken ct)
    {
        await using var journal = new RunLog(runs, request);
        var failed = false;
        try
        {
            log.LogInformation("[Run] {What}", request is null ? "Every missing day."
                : $"Asked: {request.From:yyyy-MM-dd} to {request.To:yyyy-MM-dd}, {(request.OnlyMissing ? "what is missing" : request.Flights ? "flights and noise" : "noise")}{(request.PointId is { } id ? $" of {id}" : "")}.");
            var today = DateOnly.FromDateTime(DateTime.UtcNow);
            failed |= !await TryAsync(() => request is null
                ? recorder.SaveAsync(store, Days(today.AddDays(-keepDays), today.AddDays(-1)), again: false, journal, ct)
                // A day at the airport starts in the UTC day before.
                : request.OnlyMissing ? recorder.SaveAsync(store, Days(request.From.AddDays(-1), request.To), again: false, journal, ct)
                : request.Flights ? recorder.SaveAsync(store, Days(request.From, request.To), again: true, journal, ct)
                : Task.CompletedTask, ct);
            history.Forget();

            failed |= !await TryAsync(async () =>
            {
                await stations(ct);
                var here = TrackHistoryService.DateAt(airports.Current, history.Now);
                // Flights read again change the noise of the next day too, which starts in their UTC day.
                var last = request is null ? here.AddDays(-1) : request.Flights && request.To.AddDays(1) < here ? request.To.AddDays(1) : request.To;
                await noise.SaveAsync(request?.From ?? here.AddDays(1 - keepDays), last, again: request is { OnlyMissing: false }, request?.PointId, journal, ct);
            }, ct);
            log.LogInformation("[Run] {End}", failed ? "Ended with errors." : "Everything is there.");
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

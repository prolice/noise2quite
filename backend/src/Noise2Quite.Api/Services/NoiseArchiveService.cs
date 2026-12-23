namespace Noise2Quite.Api.Services;

/// <summary>
/// Saves the noise history every few minutes and when the application stops, and brings back the
/// last 24 hours after a start. While the storage does not answer, everything goes on in memory
/// and is saved later.
/// </summary>
public sealed class NoiseArchiveService(
    NoiseHistoryService history, INoiseArchive archive, ILogger<NoiseArchiveService> log, TimeProvider? time = null)
    : BackgroundService
{
    private static readonly TimeSpan CheckInterval = TimeSpan.FromSeconds(15);
    private static readonly TimeSpan SaveInterval  = TimeSpan.FromMinutes(5);

    private readonly TimeProvider _clock = time ?? TimeProvider.System;
    private bool _failing;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(CheckInterval, _clock);
        var saved = _clock.GetUtcNow();
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                await RestoreAsync(stoppingToken);
                if (_clock.GetUtcNow() - saved < SaveInterval) continue;
                await SaveAsync(stoppingToken);
                saved = _clock.GetUtcNow();
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        await base.StopAsync(cancellationToken);
        await SaveAsync(cancellationToken);
    }

    public async Task RestoreAsync(CancellationToken ct)
    {
        var from = _clock.GetUtcNow().UtcDateTime.AddHours(-24);
        foreach (var series in history.SeriesToRestore())
        {
            var done = await TryAsync(async () => history.Restore(series,
                await archive.GetHoursAsync(series, from, ct), await archive.GetPassesAsync(series, from, ct)), ct);
            if (!done) return;
        }
    }

    public async Task SaveAsync(CancellationToken ct)
    {
        var (hours, passes) = history.TakeUnsaved();
        var h = 0;
        var p = 0;
        try
        {
            await TryAsync(async () =>
            {
                for (; h < hours.Count; h++)  await archive.SaveAsync(hours[h], ct);
                for (; p < passes.Count; p++) await archive.SaveAsync(passes[p].Series, passes[p].Pass, ct);
            }, ct);
        }
        finally
        {
            history.GiveBack(hours.Skip(h), passes.Skip(p), _clock.GetUtcNow().UtcDateTime);
        }
    }

    /// <summary>One line in the log when the storage stops answering, and one when it is back.</summary>
    private async Task<bool> TryAsync(Func<Task> work, CancellationToken ct)
    {
        try
        {
            await work();
            if (_failing) log.LogInformation("[NoiseArchive] The storage answers again.");
            _failing = false;
            return true;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (Exception ex)
        {
            if (!_failing) log.LogWarning(ex, "[NoiseArchive] The storage does not answer; the history stays in memory meanwhile.");
            _failing = true;
            return false;
        }
    }
}

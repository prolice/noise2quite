using System.Reflection;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>Gives the lines logged by the code of this solution to the run they belong to, if any.</summary>
public sealed class RunLogProvider : ILoggerProvider
{
    internal static readonly AsyncLocal<RunLog?> Current = new();

    public ILogger CreateLogger(string category) => new Writer(category.StartsWith("Noise2Quite", StringComparison.Ordinal));
    public void Dispose() { }

    private sealed class Writer(bool ours) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel level) => ours && level >= LogLevel.Information && Current.Value is not null;
        public void Log<TState>(LogLevel level, EventId id, TState state, Exception? error, Func<TState, Exception?, string> format)
        {
            if (IsEnabled(level)) Current.Value!.Add(level.ToString(), format(state, error) + (error is null ? "" : $" ({error.Message})"));
        }
    }
}

/// <summary>What a run is doing, saved every few seconds so that it can be followed from the site.</summary>
public sealed class RunLog : IRunProgress, IAsyncDisposable
{
    /// <summary>Of the program that runs: the agent. "0.6.1-alpha+" then the commit.</summary>
    public static readonly string? Version = Assembly.GetEntryAssembly()?.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;
    private const int MaxLines = 400;
    private static readonly TimeSpan Every = TimeSpan.FromSeconds(3), Alive = TimeSpan.FromSeconds(60);

    private readonly IRunStore               _store;
    private readonly RunRequest?             _request;
    private readonly DateTime                _start = DateTime.UtcNow;
    private readonly List<RunStep>           _steps = [];
    private readonly List<RunLine>           _lines = [];
    private readonly CancellationTokenSource _stop  = new();
    private readonly Task                    _saving;
    private (RunKind Kind, DateOnly Date, string Airport, DateTime Start)? _now;
    private int  _planned;
    private bool _changed;

    public string Id { get; }

    public RunLog(IRunStore store, RunRequest? request)
    {
        (_store, _request, Id) = (store, request, CosmosRunStore.IdOf(_start));
        RunLogProvider.Current.Value = this;
        _saving = SaveOftenAsync();
    }

    /// <summary>A day could not be done yet, without any error: its archive is not published.</summary>
    public bool Waits { get { lock (_steps) return _steps.Any(s => s.State == RunState.Skipped); } }

    public void Plan(int steps) => Change(() => _planned += steps);
    public void Start(RunKind kind, DateOnly date, string airport) => Change(() => _now = (kind, date, airport, DateTime.UtcNow));
    public void End(RunState state, int count, string? message = null) => Change(() =>
    {
        if (_now is not var (kind, date, airport, start)) return;
        _steps.Add(new RunStep(kind, date, state, count, Math.Round((DateTime.UtcNow - start).TotalSeconds, 1), message, airport));
        _now = null;
    });

    public void Add(string level, string text) => Change(() =>
    {
        if (_lines.Count == MaxLines) _lines.RemoveAt(0);
        _lines.Add(new RunLine(DateTime.UtcNow, level, text));
    });

    private void Change(Action change) { lock (_steps) { change(); _changed = true; } }

    private NightRun Snapshot(RunState state)
    {
        lock (_steps)
        {
            _changed = false;
            return new NightRun(Id, _request, _start, state == RunState.Running ? null : DateTime.UtcNow, DateTime.UtcNow, state,
                _now is var (kind, date, _, _) ? $"{kind} {date:yyyy-MM-dd}" : null, Math.Max(_planned, _steps.Count), [.. _steps], [.. _lines], Version);
        }
    }

    private async Task SaveOftenAsync()
    {
        var saved = DateTime.MinValue;
        while (!_stop.IsCancellationRequested)
        {
            bool due;
            lock (_steps) due = _changed || DateTime.UtcNow - saved > Alive;
            if (due)
            {
                saved = DateTime.UtcNow;
                // A journal that cannot be written never stops the work.
                try { await _store.SaveAsync(Snapshot(RunState.Running), _stop.Token); } catch (Exception) { /* the next one */ }
            }
            try { await Task.Delay(Every, _stop.Token); } catch (OperationCanceledException) { return; }
        }
    }

    public async Task CloseAsync(bool failed)
    {
        await StopAsync();
        lock (_steps) failed |= _steps.Any(s => s.State == RunState.Failed);
        await _store.SaveAsync(Snapshot(failed ? RunState.Failed : RunState.Done), CancellationToken.None);
    }

    private async Task StopAsync()
    {
        if (!_stop.IsCancellationRequested) await _stop.CancelAsync();
        await _saving;
    }

    public async ValueTask DisposeAsync()
    {
        await StopAsync();
        RunLogProvider.Current.Value = null;
    }
}

using System.Collections.Concurrent;
using Microsoft.Extensions.Logging;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

/// <summary>What is written to the audit log.</summary>
internal sealed class AuditLines : ILoggerProvider, ILogger
{
    public ConcurrentQueue<string> Written { get; } = new();
    public ILogger CreateLogger(string category)
        => category == AdminGuard.AuditCategory ? this : Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance;
    public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
    public bool IsEnabled(LogLevel level) => true;
    public void Log<TState>(LogLevel level, EventId id, TState state, Exception? e, Func<TState, Exception?, string> format)
        => Written.Enqueue(format(state, e));
    public void Dispose() { }
}

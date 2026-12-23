namespace Noise2Quite.Api.Services;

/// <summary>
/// Credits left for one kind of OpenSky request. OpenSky counts the positions and the details
/// of a flight apart, so running out of one must neither show as, nor stop, the other.
/// </summary>
public sealed class OpenSkyQuota(string name, ILogger log)
{
    private long _limitedUntilTicks;
    private int  _remaining = -1;

    /// <summary>Credits left today, as last told by OpenSky. -1: not known yet.</summary>
    public int Remaining => Volatile.Read(ref _remaining);

    /// <summary>No request before this time. In the past when nothing is limited.</summary>
    public DateTimeOffset RetryAfterUtc => new(Interlocked.Read(ref _limitedUntilTicks), TimeSpan.Zero);

    public bool IsLimited => RetryAfterUtc > DateTimeOffset.UtcNow;

    /// <summary>Waits until OpenSky accepts this kind of request again.</summary>
    internal async Task WaitAsync(CancellationToken ct)
    {
        var delay = RetryAfterUtc - DateTimeOffset.UtcNow;
        if (delay <= TimeSpan.Zero) return;
        log.LogWarning("[{Quota}] Rate-limited by OpenSky – waiting {Sec:F1}s before retrying.", name, delay.TotalSeconds);
        await Task.Delay(delay, ct);
    }

    /// <summary>Reads what a response says about the credits left and the time to wait.</summary>
    internal void Record(HttpResponseMessage response)
    {
        if (Header(response, "X-Rate-Limit-Remaining") is { } remaining)
        {
            Volatile.Write(ref _remaining, remaining);
            log.LogDebug("[{Quota}] X-Rate-Limit-Remaining: {Remaining}", name, remaining);
        }

        if (Header(response, "X-Rate-Limit-Retry-After-Seconds") is > 0 and var seconds)
        {
            var until = DateTimeOffset.UtcNow.AddSeconds(seconds);
            Interlocked.Exchange(ref _limitedUntilTicks, until.UtcTicks);
            Volatile.Write(ref _remaining, 0);
            log.LogWarning("[{Quota}] OpenSky rate-limit hit – retry after {Sec}s (until {Until:HH:mm:ss} UTC).",
                name, seconds, until.UtcDateTime);
        }
    }

    private static int? Header(HttpResponseMessage response, string header)
        => response.Headers.TryGetValues(header, out var values)
        && int.TryParse(values.FirstOrDefault(), out var value) ? value : null;
}

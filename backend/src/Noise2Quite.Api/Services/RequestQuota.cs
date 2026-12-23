namespace Noise2Quite.Api.Services;

/// <summary>
/// Requests left for one kind of data at one provider. OpenSky counts the positions and the
/// details of a flight apart, so running out of one must neither show as, nor stop, the other.
/// </summary>
public sealed class RequestQuota(string name, ILogger log)
{
    private long _limitedUntilTicks;
    private int  _remaining = -1;

    /// <summary>Requests or credits left today, as last told by the provider. -1: not known.</summary>
    public int Remaining => Volatile.Read(ref _remaining);

    /// <summary>No request before this time. In the past when nothing is limited.</summary>
    public DateTimeOffset RetryAfterUtc => new(Interlocked.Read(ref _limitedUntilTicks), TimeSpan.Zero);

    /// <summary>Nobody waits for the end of it: another source is used, or nothing is shown.</summary>
    public bool IsLimited => RetryAfterUtc > DateTimeOffset.UtcNow;

    /// <summary>Reads what a response says about the requests left and the time to wait.</summary>
    internal void Record(HttpResponseMessage response)
    {
        if (Header(response, "X-Rate-Limit-Remaining") is { } remaining)
        {
            Volatile.Write(ref _remaining, remaining);
            log.LogDebug("[{Quota}] X-Rate-Limit-Remaining: {Remaining}", name, remaining);
        }

        var seconds = Header(response, "X-Rate-Limit-Retry-After-Seconds");
        if (response.StatusCode == System.Net.HttpStatusCode.TooManyRequests)
            seconds ??= (int?)response.Headers.RetryAfter?.Delta?.TotalSeconds ?? 60;
        if (seconds is not > 0) return;

        var until = DateTimeOffset.UtcNow.AddSeconds(seconds.Value);
        Interlocked.Exchange(ref _limitedUntilTicks, until.UtcTicks);
        Volatile.Write(ref _remaining, 0);
        log.LogWarning("[{Quota}] Rate limit reached – no request before {Until:HH:mm:ss} UTC ({Sec}s).",
            name, until.UtcDateTime, seconds);
    }

    private static int? Header(HttpResponseMessage response, string header)
        => response.Headers.TryGetValues(header, out var values)
        && int.TryParse(values.FirstOrDefault(), out var value) ? value : null;
}

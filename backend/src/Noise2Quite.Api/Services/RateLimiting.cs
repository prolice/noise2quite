using System.Net;
using System.Net.Sockets;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.RateLimiting;

namespace Noise2Quite.Api.Services;

/// <summary>Requests per minute and per client address.</summary>
public sealed class RateLimitSettings
{
    public const string Section = "RateLimiting";

    /// <summary>Everything together. An open map needs about 5 requests a minute, 100 at loading.</summary>
    public int Global    { get; init; } = 600;
    /// <summary>Routes that compute a lot or call an external service.</summary>
    public int Expensive { get; init; } = 120;
    /// <summary>New addresses per HOUR: each is a whole day to compute.</summary>
    public int AddressReport { get; init; } = 20;
    public int Login     { get; init; } = 10;
    public int Sensitive { get; init; } = 5;
}

public static class RateLimits
{
    public const string Expensive = "expensive";
    public const string AddressReport = "address-report";
    public const string Login     = "auth-login";
    public const string Sensitive = "auth-sensitive";

    public static void AddClientRateLimits(this IServiceCollection services, IConfiguration config)
    {
        var limits = config.GetSection(RateLimitSettings.Section).Get<RateLimitSettings>() ?? new();

        services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            options.OnRejected = (context, _) =>
            {
                if (context.Lease.TryGetMetadata(MetadataName.RetryAfter, out var wait))
                    context.HttpContext.Response.Headers.RetryAfter = ((int)Math.Ceiling(wait.TotalSeconds)).ToString();
                return ValueTask.CompletedTask;
            };

            options.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(c => PerMinute(c, limits.Global));
            options.AddPolicy(Expensive, c => PerMinute(c, limits.Expensive));
            options.AddPolicy(AddressReport, c => PerMinute(c, limits.AddressReport, minutes: 60));
            options.AddPolicy(Login,     c => PerMinute(c, limits.Login));
            options.AddPolicy(Sensitive, c => PerMinute(c, limits.Sensitive));
        });
    }

    private static RateLimitPartition<string> PerMinute(HttpContext context, int permits, int minutes = 1)
        => RateLimitPartition.GetFixedWindowLimiter(ClientKey(context.Connection.RemoteIpAddress),
            _ => new FixedWindowRateLimiterOptions { PermitLimit = permits, Window = TimeSpan.FromMinutes(minutes), QueueLimit = 0 });

    /// <summary>The address; for IPv6 its /64 network, since one subscriber owns all of it.</summary>
    public static string ClientKey(IPAddress? address)
    {
        if (address is null) return "unknown";
        if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();
        if (address.AddressFamily != AddressFamily.InterNetworkV6) return address.ToString();

        var bytes = address.GetAddressBytes();
        Array.Clear(bytes, 8, 8);
        return new IPAddress(bytes) + "/64";
    }
}

/// <summary>
/// Reverse proxies in front of the API. Only the X-Forwarded-* headers they add are believed;
/// with nothing configured the headers are ignored, since any client can send them.
/// </summary>
public sealed class ReverseProxySettings
{
    public const string Section = "ReverseProxy";

    /// <summary>Addresses in CIDR notation, for example 10.0.0.0/8 or 192.0.2.7/32.</summary>
    public string[] TrustedNetworks { get; init; } = [];
    /// <summary>Number of proxies in a row.</summary>
    public int ForwardLimit { get; init; } = 1;

    public static void Use(WebApplication app)
    {
        var settings = app.Configuration.GetSection(Section).Get<ReverseProxySettings>();
        if (settings is not { TrustedNetworks.Length: > 0 }) return;

        var options = new ForwardedHeadersOptions
        {
            ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto,
            ForwardLimit     = settings.ForwardLimit,
        };
        options.KnownProxies.Clear();
        options.KnownIPNetworks.Clear();
        foreach (var network in settings.TrustedNetworks) options.KnownIPNetworks.Add(System.Net.IPNetwork.Parse(network));
        app.UseForwardedHeaders(options);
    }
}

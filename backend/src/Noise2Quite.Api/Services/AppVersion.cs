using System.Reflection;
using Microsoft.AspNetCore.Diagnostics.HealthChecks;

namespace Noise2Quite.Api.Services;

/// <summary>The commit this program was built from. The deployment waits until /health gives the new one.</summary>
public static class AppVersion
{
    public static readonly string Commit = CommitOf(
        typeof(AppVersion).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion);

    /// <summary>The build writes it after a plus sign.</summary>
    public static string CommitOf(string? version)
        => version?.Split('+', 2) is [_, { Length: > 0 } commit] ? commit : "unknown";

    public static HealthCheckOptions HealthOptions => new()
    {
        ResponseWriter = (context, report) =>
        {
            context.Response.ContentType = "text/plain";
            context.Response.Headers["X-App-Version"] = Commit;
            return context.Response.WriteAsync(report.Status.ToString());
        },
    };
}

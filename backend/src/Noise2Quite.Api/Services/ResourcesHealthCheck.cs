using Microsoft.Extensions.Diagnostics.HealthChecks;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Health check that verifies all required runtime resource files exist on disk.
/// Exposed at GET /health (together with the default health check).
///
/// Returns Degraded (not Unhealthy) so the process keeps running and the problem
/// is surfaced clearly in logs without triggering an App Service restart loop.
/// </summary>
public sealed class ResourcesHealthCheck : IHealthCheck
{
    private readonly ResourcePathResolver _resolver;
    private readonly ILogger<ResourcesHealthCheck> _log;

    public ResourcesHealthCheck(
        ResourcePathResolver           resolver,
        ILogger<ResourcesHealthCheck>  log)
    {
        _resolver = resolver;
        _log      = log;
    }

    public Task<HealthCheckResult> CheckHealthAsync(
        HealthCheckContext   context,
        CancellationToken    cancellationToken = default)
    {
        // Files that MUST exist for the application to function correctly.
        var required = new (string Label, string Path)[]
        {
            ("airports.dat",    _resolver.AirportsDat),
            ("noise_raw.csv",   _resolver.NoiseRawCsv),
            ("planes.dat",      _resolver.PlanesDat),
        };

        // Directories that MUST exist (files inside may vary at runtime).
        var requiredDirs = new (string Label, string Path)[]
        {
            ("virtualNoisePoints/", _resolver.VirtualNoisePointsDir),
            ("images/",             _resolver.ImagesDir),
        };

        var missing = new List<string>();

        foreach (var (label, path) in required)
        {
            if (!File.Exists(path))
            {
                missing.Add(label);
                _log.LogError("[ResourcesHealthCheck] Required file missing: {Label} (expected at {Path})",
                    label, path);
            }
        }

        foreach (var (label, path) in requiredDirs)
        {
            if (!Directory.Exists(path))
            {
                missing.Add(label);
                _log.LogError("[ResourcesHealthCheck] Required directory missing: {Label} (expected at {Path})",
                    label, path);
            }
        }

        if (missing.Count == 0)
        {
            return Task.FromResult(HealthCheckResult.Healthy("All required resource files are present."));
        }

        var description = $"Missing resource(s): {string.Join(", ", missing)}";
        return Task.FromResult(HealthCheckResult.Degraded(description));
    }
}


using Microsoft.Extensions.Hosting;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Single source of truth for resolving runtime resource file paths.
///
/// Resolution strategy (first match wins):
///   1. <see cref="AppContext.BaseDirectory"/>/<paramref name="relativePath"/>
///      → correct in all published/Docker deployments where files are copied next to the DLL.
///   2. <see cref="IHostEnvironment.ContentRootPath"/>/<paramref name="relativePath"/>
///      → fallback for IDE "run from source" without a full publish.
///
/// All public members accept a path expressed with forward-slash segments
/// (e.g. "resources/noise_raw.csv") and normalise separators internally.
///
/// Convention for this project:
///   resources/airports.dat                         – OpenFlights airport database
///   resources/noise_raw.csv                        – ICAO/FAA certification noise data
///   resources/virtualNoisePoints/<icao>.json       – virtual sensor coordinates per airport
///   resources/images/<filename>                    – app branding images (served via HTTP)
///   resources/aircraft-registry.zip                – type, airline and registration of each aircraft
/// </summary>
public sealed class ResourcePathResolver
{
    private readonly string _baseDir;
    private readonly string _contentRoot;

    public ResourcePathResolver(IHostEnvironment env)
    {
        _baseDir     = AppContext.BaseDirectory;
        _contentRoot = env.ContentRootPath;
    }

    // ── Public API ────────────────────────────────────────────────────────────

    /// <summary>
    /// Returns the absolute path to a resource file, trying AppContext.BaseDirectory first
    /// then ContentRootPath.  Returns the BaseDirectory candidate regardless of whether
    /// the file exists so callers can log a meaningful missing-file message.
    /// </summary>
    public string Resolve(params string[] pathSegments)
    {
        var relative = Path.Combine(pathSegments);

        var candidate1 = Path.GetFullPath(Path.Combine(_baseDir, relative));
        if (File.Exists(candidate1)) return candidate1;

        var candidate2 = Path.GetFullPath(Path.Combine(_contentRoot, relative));
        if (File.Exists(candidate2)) return candidate2;

        // Return the primary candidate so the caller's "not found" log is deterministic.
        return candidate1;
    }

    /// <summary>
    /// Returns the absolute path to a resource directory.
    /// Tries AppContext.BaseDirectory first, then ContentRootPath.
    /// </summary>
    public string ResolveDirectory(params string[] pathSegments)
    {
        var relative = Path.Combine(pathSegments);

        var candidate1 = Path.GetFullPath(Path.Combine(_baseDir, relative));
        if (Directory.Exists(candidate1)) return candidate1;

        var candidate2 = Path.GetFullPath(Path.Combine(_contentRoot, relative));
        if (Directory.Exists(candidate2)) return candidate2;

        return candidate1;
    }

    // ── Well-known helpers ────────────────────────────────────────────────────

    /// <summary>Absolute path to resources/airports.dat.</summary>
    public string AirportsDat         => Resolve("resources", "airports.dat");

    /// <summary>Absolute path to resources/routes.csv.gz.</summary>
    public string RouteTable          => Resolve("resources", "routes.csv.gz");

    /// <summary>Absolute path to the runways, taxiways and stands of an airport. It may not exist.</summary>
    public string GroundFile(string icao) => Resolve("resources", "ground", $"{icao.ToUpperInvariant()}.json");

    /// <summary>Absolute path to resources/noise_raw.csv.</summary>
    public string NoiseRawCsv         => Resolve("resources", "noise_raw.csv");


    /// <summary>Absolute directory path for resources/virtualNoisePoints/.</summary>
    public string VirtualNoisePointsDir => ResolveDirectory("resources", "virtualNoisePoints");

    /// <summary>Absolute path to a specific virtual noise points file.</summary>
    public string VirtualNoisePointsFile(string icao)
        => Resolve("resources", "virtualNoisePoints", $"virtual_noise_points_{icao.ToLowerInvariant()}.json");

    /// <summary>Absolute directory path for resources/images/.</summary>
    public string ImagesDir           => ResolveDirectory("resources", "images");

    /// <summary>Absolute path to resources/aircraft-registry.zip.</summary>
    public string AircraftRegistry    => Resolve("resources", "aircraft-registry.zip");
}


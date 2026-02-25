using System.Text.Json;

namespace Noise2Quite.Api.Endpoints;

/// <summary>
/// Endpoints for persisting the client-side flight position cache to disk.
/// The browser cannot write files directly, so the Angular frontend POSTs
/// its radar-lap JSON here every 4 seconds and the backend writes it to the
/// configured output folder.
/// </summary>
public static class FlightCacheEndpoints
{
    /// <summary>
    /// Folder where cache files are written, relative to the application root.
    /// Can be overridden in appsettings via "FlightCache:OutputFolder".
    /// </summary>
    private const string DefaultOutputFolder = "flight-cache";

    public static IEndpointRouteBuilder MapFlightCacheEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app
            .MapGroup("/api/cache")
            .WithTags("FlightCache")
            .WithOpenApi();

        group.MapPost("/flight-positions", SaveFlightPositions)
             .WithName("SaveFlightPositions")
             .WithSummary("Persist the client-side flight-position cache (radar laps) as a JSON file on the server.")
             .Produces(200)
             .Produces(400);

        group.MapGet("/flight-positions", ListFlightCacheFiles)
             .WithName("ListFlightCacheFiles")
             .WithSummary("List available flight-position cache files stored on the server.")
             .Produces<IReadOnlyList<string>>(200);

        return app;
    }

    // ─────────────────────────────────────────────────────────────────────────

    private static async Task<IResult> SaveFlightPositions(
        HttpRequest            request,
        IConfiguration         config,
        IWebHostEnvironment    env,
        ILogger<Program>       logger,
        CancellationToken      ct)
    {
        // ── Read the raw JSON body ────────────────────────────────────────────
        using var reader = new StreamReader(request.Body);
        var body = await reader.ReadToEndAsync(ct);

        if (string.IsNullOrWhiteSpace(body))
            return Results.BadRequest(new { error = "Empty body." });

        // ── Basic validation: parse & extract metadata ────────────────────────
        FlightCacheMeta meta;
        try
        {
            using var doc = JsonDocument.Parse(body);
            var root = doc.RootElement;
            meta = new FlightCacheMeta(
                Airport:  root.TryGetProperty("airport",  out var ap) ? ap.GetString() ?? "UNKNOWN" : "UNKNOWN",
                LastUtc:  root.TryGetProperty("lastFrameUtc", out var lu) ? lu.GetString() ?? "" : "",
                Frames:   root.TryGetProperty("frameCount",  out var fc) ? fc.GetInt32() : 0
            );
        }
        catch (JsonException ex)
        {
            logger.LogWarning("[FlightCache] Invalid JSON body: {Msg}", ex.Message);
            return Results.BadRequest(new { error = "Invalid JSON payload." });
        }

        // ── Resolve output folder ─────────────────────────────────────────────
        var relativeFolder = config["FlightCache:OutputFolder"] ?? DefaultOutputFolder;
        var outputFolder   = Path.IsPathRooted(relativeFolder)
            ? relativeFolder
            : Path.Combine(env.ContentRootPath, relativeFolder);

        Directory.CreateDirectory(outputFolder);

        // ── Build filename: flight-cache-{ICAO}-{date}.json ──────────────────
        // Use the date from the last frame so the file reflects the actual data date.
        var dateTag = string.IsNullOrEmpty(meta.LastUtc)
            ? DateTime.UtcNow.ToString("yyyy-MM-dd")
            : meta.LastUtc[..10];   // "yyyy-MM-dd" from ISO-8601

        var safeIcao = string.Concat(meta.Airport.Where(char.IsLetterOrDigit));
        var fileName = $"flight-cache-{safeIcao}-{dateTag}.json";
        var filePath = Path.Combine(outputFolder, fileName);

        // ── Write (overwrite) the file atomically via a temp file ─────────────
        var tmpPath = filePath + ".tmp";
        await File.WriteAllTextAsync(tmpPath, body, ct);
        File.Move(tmpPath, filePath, overwrite: true);

        logger.LogDebug("[FlightCache] Saved {Frames} frames → {File}", meta.Frames, filePath);

        return Results.Ok(new
        {
            file       = fileName,
            airport    = meta.Airport,
            frames     = meta.Frames,
            savedAtUtc = DateTime.UtcNow.ToString("O"),
        });
    }

    // ─────────────────────────────────────────────────────────────────────────

    private static IResult ListFlightCacheFiles(
        IConfiguration      config,
        IWebHostEnvironment env,
        ILogger<Program>    logger)
    {
        var relativeFolder = config["FlightCache:OutputFolder"] ?? DefaultOutputFolder;
        var outputFolder   = Path.IsPathRooted(relativeFolder)
            ? relativeFolder
            : Path.Combine(env.ContentRootPath, relativeFolder);

        if (!Directory.Exists(outputFolder))
            return Results.Ok(Array.Empty<string>());

        var files = Directory
            .GetFiles(outputFolder, "flight-cache-*.json")
            .Select(Path.GetFileName)
            .OrderByDescending(f => f)
            .ToList();

        return Results.Ok(files);
    }

    // ── Private DTO ──────────────────────────────────────────────────────────
    private sealed record FlightCacheMeta(string Airport, string LastUtc, int Frames);
}



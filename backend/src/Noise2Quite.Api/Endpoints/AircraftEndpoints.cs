using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Endpoints;

/// <summary>Registers aircraft, wikidata, and country-flag endpoints.</summary>
public static class AircraftEndpoints
{
    public static IEndpointRouteBuilder MapAircraftEndpoints(this IEndpointRouteBuilder app)
    {
        // ── Aircraft group ────────────────────────────────────────────────────
        var aircraft = app.MapGroup("/api/aircraft")
                          .WithTags("Aircraft");

        aircraft.MapGet("{icao24}/photo", GetPhoto)
                .WithName("GetAircraftPhoto").RequireRateLimiting(RateLimits.Expensive).AllowAnonymous()
                .WithSummary("Returns the first available photo for an aircraft by ICAO24 hex code.")
                .Produces<PlanePhotoResponse>(200)
                .Produces(404);

        aircraft.MapGet("noise/{aircraftType}", GetNoiseData)
                .WithName("GetAircraftNoise").AllowAnonymous()
                .WithSummary("Returns certified noise levels (EPNdB) for an aircraft type from noise_raw.csv.")
                .WithDescription(
                    "Accepts an ICAO designator (A20N) or an exact type name (A320-251N). " +
                    "Values are averaged across all certified MTOW variants.")
                .Produces<NoiseDataResponse>(200)
                .Produces(404);

        aircraft.MapGet("{icao24}/enrich", EnrichAircraftType)
                .WithName("EnrichAircraftType").RequireRateLimiting(RateLimits.Expensive).AllowAnonymous()
                .WithSummary("Enriches a type hint with Wikidata metadata, noise data and flight route.")
                .WithDescription(
                    "Phase 0: OpenSky flights/aircraft for route + authoritative callsign. " +
                    "Then typeHint, Wikidata and noise DB, exact matches only.")
                .Produces<AircraftTypeResponse>(200);

        aircraft.MapGet("{icao24}/flightinfo", GetFlightInfo)
                .WithName("GetFlightInfo").RequireRateLimiting(RateLimits.Expensive)
                .WithSummary("Returns the most recent flight route (origin/destination) for an aircraft.")
                .WithDescription(
                    "Usual route of the callsign when the track agrees with it, otherwise OpenSky (±2 h). " +
                    "OpenSky answers are cached for 5 minutes per ICAO24. " +
                    "Returns 204 when no flight data is available.")
                .Produces<FlightRouteInfo>(200)
                .Produces(204);

        aircraft.MapGet("{icao24}/metadata", GetMetadata)
                .WithName("GetAircraftMetadata").AllowAnonymous()
                .WithSummary("Returns aircraft metadata from the local CSV database: typecode, model, operator, registration.")
                .Produces<CsvAircraftRecord>(200)
                .Produces(204);

        // ── Aircraft database management ──────────────────────────────────────
        aircraft.MapPost("db/upload", UploadAircraftDb)
                .WithName("UploadAircraftDb")
                .RequireAuthorization("AdminPanel")
                .WithSummary("Uploads a new full OpenSky aircraft-database CSV, splits it into ≤20 MB parts and reloads.")
                .WithDescription(
                    "Accepts the raw full CSV as multipart/form-data (field name: 'file') or as application/octet-stream body. " +
                    "The service splits the upload into part_001.csv … part_NNN.csv files (≤20 MB each), " +
                    "deletes the previous parts, and hot-reloads the in-memory dictionary — no restart needed. " +
                    "Only the last version of the database is kept on disk.")
                .Produces<AircraftDbUploadResult>(200)
                .Produces(400)
                .DisableAntiforgery();

        aircraft.MapGet("db/status", GetAircraftDbStatus)
                .WithName("GetAircraftDbStatus").RequireAuthorization(Policies.AdminPanel)
                .WithSummary("Returns the current aircraft database status: record count and part file names.")
                .Produces<AircraftDbStatusResult>(200);

        // ── Wikidata group ────────────────────────────────────────────────────
        var wikidata = app.MapGroup("/api/wikidata")
                          .WithTags("Wikidata");

        wikidata.MapGet("aircraft", GetWikidataAircraft)
                .WithName("GetWikidataAircraftTypes").RequireRateLimiting(RateLimits.Expensive)
                .WithSummary("Returns all aircraft types from the Wikidata SPARQL database.")
                .WithDescription(
                    "Loaded lazily on first request, cached in memory thereafter. " +
                    "Filter with ?icao= or ?iata= query params.")
                .Produces<IReadOnlyList<WikidataAircraftType>>(200);

        wikidata.MapGet("aircraft/{icaoDesignator}", GetWikidataByIcao)
                .WithName("GetWikidataByIcao").RequireRateLimiting(RateLimits.Expensive)
                .WithSummary("Looks up a single aircraft type by ICAO designator (e.g. B738).")
                .Produces<WikidataAircraftType>(200)
                .Produces(404);

        // ── Countries group ───────────────────────────────────────────────────
        var countries = app.MapGroup("/api/countries")
                           .WithTags("Countries");

        countries.MapGet("{country}/flag", GetFlagImage)
                 .WithName("GetCountryFlagImage").AllowAnonymous()
                 .WithSummary("Returns the flag PNG image for a country name.")
                 .Produces(200, contentType: "image/png")
                 .Produces(404);

        countries.MapGet("{country}/flag-url", GetFlagUrl)
                 .WithName("GetCountryFlagUrl").AllowAnonymous()
                 .WithSummary("Returns the resolved ISO-2 code and flag image URL for a country name.")
                 .Produces<FlagUrlResponse>(200)
                 .Produces(404);

        return app;
    }

    // ─── Handlers ─────────────────────────────────────────────────────────────

    private static readonly IResult InvalidIcao24 = Results.BadRequest("Invalid ICAO24: 6 hexadecimal digits.");

    /// <summary>Refuses anything else before it reaches a cache or another service.</summary>
    private static bool IsIcao24(string? icao24)
        => icao24?.Trim() is { Length: 6 } hex && hex.All(char.IsAsciiHexDigit);

    private static void KeepForADay(HttpResponse response)
        => response.Headers.CacheControl = "public,max-age=86400";

    private static async Task<IResult> GetPhoto(
        string               icao24,
        PlanespottersService svc,
        HttpResponse         response,
        CancellationToken    ct)
    {
        if (!IsIcao24(icao24)) return InvalidIcao24;
        var photo = await svc.GetPhotoAsync(icao24, ct);
        if (photo is not null) KeepForADay(response);
        return photo is not null
            ? Results.Ok(photo)
            : Results.NotFound(new { message = $"No photo found for {icao24.ToUpperInvariant()}." });
    }

    private static IResult GetNoiseData(
        string           aircraftType,
        NoiseDataService noiseSvc)
    {
        if (string.IsNullOrWhiteSpace(aircraftType))
            return Results.BadRequest("Aircraft type is required.");
        var result = noiseSvc.Lookup(aircraftType.Trim());
        return result is not null
            ? Results.Ok(result)
            : Results.NotFound(new { message = $"No certified noise level for {aircraftType}." });
    }

    private static IResult GetMetadata(
        string                     icao24,
        AircraftCsvMetadataService metaSvc)
    {
        if (!IsIcao24(icao24)) return InvalidIcao24;
        var meta = metaSvc.Lookup(icao24.Trim());
        return meta is not null ? Results.Ok(meta) : Results.NoContent();
    }

    private static async Task<IResult> GetFlightInfo(
        string                    icao24,
        string?                   callsign,
        FlightRouteService        routes,
        CancellationToken         ct)
    {
        if (!IsIcao24(icao24)) return InvalidIcao24;
        var route = await routes.GetAsync(icao24.Trim(), callsign?.Trim(), ct);
        return route is not null
            ? Results.Ok(route)
            : Results.NoContent();
    }

    private static async Task<IResult> EnrichAircraftType(
        string                    icao24,
        string?                   typeHint,
        string?                   callsign,
        string?                   originCountry,
        AircraftEnrichmentService enrichSvc,
        CancellationToken         ct)
    {
        if (!IsIcao24(icao24)) return InvalidIcao24;
        var result = await enrichSvc.EnrichAsync(
            icao24.Trim(), typeHint?.Trim(),
            callsign?.Trim(), originCountry?.Trim(), ct);
        return Results.Ok(result);
    }

    private static async Task<IResult> GetWikidataAircraft(
        WikidataAircraftService wikidataSvc,
        string?                 icao,
        string?                 iata,
        CancellationToken       ct)
    {
        if (!string.IsNullOrWhiteSpace(icao))
        {
            var single = await wikidataSvc.GetByIcaoDesignatorAsync(icao, ct);
            return Results.Ok(single is not null ? new[] { single } : []);
        }
        if (!string.IsNullOrWhiteSpace(iata))
        {
            var single = await wikidataSvc.GetByIataCodeAsync(iata, ct);
            return Results.Ok(single is not null ? new[] { single } : []);
        }
        var all = await wikidataSvc.GetAllAsync(ct);
        return Results.Ok(all);
    }

    private static async Task<IResult> GetWikidataByIcao(
        string                  icaoDesignator,
        WikidataAircraftService wikidataSvc,
        CancellationToken       ct)
    {
        if (string.IsNullOrWhiteSpace(icaoDesignator))
            return Results.BadRequest("ICAO designator is required.");
        var result = await wikidataSvc.GetByIcaoDesignatorAsync(icaoDesignator, ct);
        return result is not null
            ? Results.Ok(result)
            : Results.NotFound(new { message = $"No Wikidata entry for '{icaoDesignator.ToUpperInvariant()}'." });
    }

    private static async Task<IResult> GetFlagImage(
        string             country,
        CountryFlagService svc,
        HttpResponse       response,
        CancellationToken  ct)
    {
        if (string.IsNullOrWhiteSpace(country))
            return Results.BadRequest("Country name is required.");
        var png = await svc.GetFlagPngAsync(country, ct);
        if (png is not null) KeepForADay(response);
        return png is not null
            ? Results.Bytes(png, contentType: "image/png",
                            fileDownloadName: null,
                            enableRangeProcessing: false)
            : Results.NotFound(new { message = $"No flag found for '{country}'." });
    }

    private static IResult GetFlagUrl(
        string             country,
        CountryFlagService svc)
    {
        if (string.IsNullOrWhiteSpace(country))
            return Results.BadRequest("Country name is required.");
        var iso2 = svc.ResolveIso2(country);
        return iso2 is not null
            ? Results.Ok(new FlagUrlResponse(
                Iso2:    iso2,
                FlagUrl: $"https://flagcdn.com/w40/{iso2.ToLowerInvariant()}.png"))
            : Results.NotFound(new { message = $"No ISO-2 code found for '{country}'." });
    }

    /// <summary>
    /// Accepts either:
    ///   • multipart/form-data with a field named "file"  (browser / Swagger UI)
    ///   • application/octet-stream body                  (curl / scripts)
    /// Streams the CSV into <see cref="AircraftCsvMetadataService.ReplaceWithNewCsvAsync"/>.
    /// </summary>
    private static async Task<IResult> UploadAircraftDb(
        HttpContext                context,
        AircraftCsvMetadataService metaSvc,
        CancellationToken          ct)
    {
        Stream? csvStream = null;

        var contentType = context.Request.ContentType ?? string.Empty;

        if (contentType.StartsWith("multipart/form-data", StringComparison.OrdinalIgnoreCase))
        {
            var form = await context.Request.ReadFormAsync(ct);
            var file = form.Files["file"];
            if (file is null || file.Length == 0)
                return Results.BadRequest("No file provided. Use multipart/form-data with field name 'file'.");
            if (!file.FileName.EndsWith(".csv", StringComparison.OrdinalIgnoreCase))
                return Results.BadRequest("Only .csv files are accepted.");
            csvStream = file.OpenReadStream();
        }
        else
        {
            // Raw octet-stream body
            if (context.Request.ContentLength is 0 or null)
                return Results.BadRequest("Empty request body. Supply the CSV as the raw request body or as multipart/form-data.");
            csvStream = context.Request.Body;
        }

        try
        {
            var count = await metaSvc.ReplaceWithNewCsvAsync(csvStream, ct);
            return Results.Ok(new AircraftDbUploadResult(
                RecordsLoaded: count,
                PartFiles:     metaSvc.PartFileNames,
                ReplacedAtUtc: DateTime.UtcNow));
        }
        catch (OperationCanceledException)
        {
            return Results.StatusCode(499); // client closed request
        }
        catch (Exception ex)
        {
            return Results.Problem(
                title:  "Aircraft database upload failed",
                detail: ex.Message,
                statusCode: 500);
        }
        finally
        {
            if (csvStream is not null &&
                !ReferenceEquals(csvStream, context.Request.Body))
                await csvStream.DisposeAsync();
        }
    }

    private static IResult GetAircraftDbStatus(AircraftCsvMetadataService metaSvc)
        => Results.Ok(new AircraftDbStatusResult(
            RecordCount: metaSvc.RecordCount,
            PartFiles:   metaSvc.PartFileNames,
            MaxPartMB:   AircraftCsvMetadataService.MaxPartBytes / (1024.0 * 1024.0)));
}

// ─── Response DTOs ────────────────────────────────────────────────────────────

/// <summary>Response body for POST /api/aircraft/db/upload.</summary>
public sealed record AircraftDbUploadResult(
    int                    RecordsLoaded,
    IReadOnlyList<string>  PartFiles,
    DateTime               ReplacedAtUtc
);

/// <summary>Response body for GET /api/aircraft/db/status.</summary>
public sealed record AircraftDbStatusResult(
    int                    RecordCount,
    IReadOnlyList<string>  PartFiles,
    double                 MaxPartMB
);

/// <summary>Response body for GET /api/countries/{country}/flag-url.</summary>
public sealed record FlagUrlResponse(string Iso2, string FlagUrl);

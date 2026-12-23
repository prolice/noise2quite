using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Endpoints;

/// <summary>Registers aircraft and country-flag endpoints.</summary>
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
                .WithSummary("Returns the registry record, certified noise levels and flight route of an aircraft.")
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
                .WithSummary("Returns aircraft metadata from the embedded registry: typecode, model, operator, registration.")
                .Produces<AircraftRecord>(200)
                .Produces(204);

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
        AircraftRegistryService metaSvc)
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
        AircraftEnrichmentService enrichSvc,
        CancellationToken         ct,
        bool                      route = true)
    {
        if (!IsIcao24(icao24)) return InvalidIcao24;
        var result = await enrichSvc.EnrichAsync(
            icao24.Trim(), typeHint?.Trim(),
            callsign?.Trim(), route, ct);
        return Results.Ok(result);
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
}

// ─── Response DTOs ────────────────────────────────────────────────────────────

/// <summary>Response body for GET /api/countries/{country}/flag-url.</summary>
public sealed record FlagUrlResponse(string Iso2, string FlagUrl);

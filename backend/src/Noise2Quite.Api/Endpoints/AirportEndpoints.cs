using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Endpoints;

public static class AirportEndpoints
{
    public static IEndpointRouteBuilder MapAirportEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/airports").WithTags("Airports");

        // GET /api/airports/search?q=EBCI&max=10
        group.MapGet("/search", SearchAirports)
             .WithName("SearchAirports").AllowAnonymous()
             .WithSummary("Search airports by ICAO, IATA, name, or city. Returns up to max results.")
             .Produces<IReadOnlyList<AirportDto>>(200);

        // GET /api/airports/active
        group.MapGet("/active", GetActive)
             .WithName("GetActiveAirport").AllowAnonymous()
             .WithSummary("Returns the currently active airport with bounding box and VNP count.")
             .Produces<ActiveAirportDto>(200);

        // PUT /api/airports/active
        group.MapPut("/active", SetActive)
             .WithName("SetActiveAirport").RequireAuthorization(Policies.SwitchAirport)
             .WithSummary("Switch the active airport. Reloads VNPs and updates the traffic bounding box.")
             .Produces<ActiveAirportDto>(200)
             .Produces(404);

        // GET /api/airports/{icao}
        group.MapGet("/{icao}", GetByIcao)
             .WithName("GetAirportByIcao").AllowAnonymous()
             .WithSummary("Returns a single airport by its ICAO code.")
             .Produces<AirportDto>(200)
             .Produces(404);

        return app;
    }

    // ── Handlers ──────────────────────────────────────────────────────────────

    private static IResult SearchAirports(
        string               q,
        AirportsDatService   airports,
        AirportSwitchService airportSwitch,
        int                  max = 10)
    {
        if (string.IsNullOrWhiteSpace(q) || q.Length < 2)
            return Results.Ok(Array.Empty<AirportDto>());

        var results   = airports.Search(q.Trim(), Math.Clamp(max, 1, 30));
        var available = airportSwitch.ListAvailableVnpIcaos();

        var dtos = results.Select(r => new AirportDto(
            r.Icao, r.Iata, r.Name, r.City, r.Country, r.Lat, r.Lon,
            HasVnpFile: available.Contains(r.Icao, StringComparer.OrdinalIgnoreCase),
            Timezone:   r.Timezone
        )).ToList();

        return Results.Ok(dtos);
    }

    private static IResult GetActive(AirportSwitchService airportSwitch)
        => Results.Ok(airportSwitch.CurrentDto());

    private static async Task<IResult> SetActive(
        SetActiveAirportRequest  request,
        AirportsDatService       airports,
        AirportSwitchService     airportSwitch,
        MetarService             metar,
        LiveSnapshotService      live,
        CancellationToken        ct)
    {
        if (string.IsNullOrWhiteSpace(request.Icao))
            return Results.BadRequest("ICAO code is required.");

        var icao   = request.Icao.Trim().ToUpperInvariant();
        var record = airports.FindByIcao(icao);

        // If not in airports.dat AND no VNP file exists, still proceed —
        // the user may be adding a custom/unlisted airport.
        var dto = airportSwitch.Switch(icao, request.RadiusKm);
        // The browser asks for the weather of the new airport right after this answer.
        if (dto is not null)
        {
            await metar.RefreshAsync(ct);
            live.Refresh();
        }
        return dto is not null
            ? Results.Ok(dto)
            : Results.NotFound(new { error = $"Airport '{icao}' not found and no VNP file available." });
    }

    private static IResult GetByIcao(
        string               icao,
        AirportsDatService   airports,
        AirportSwitchService airportSwitch)
    {
        var record = airports.FindByIcao(icao);
        if (record is null)
            return Results.NotFound(new { error = $"Airport '{icao.ToUpperInvariant()}' not found." });

        var available = airportSwitch.ListAvailableVnpIcaos();
        var dto = new AirportDto(
            record.Icao, record.Iata, record.Name, record.City, record.Country,
            record.Lat, record.Lon,
            HasVnpFile: available.Contains(record.Icao, StringComparer.OrdinalIgnoreCase),
            Timezone:   record.Timezone);
        return Results.Ok(dto);
    }
}




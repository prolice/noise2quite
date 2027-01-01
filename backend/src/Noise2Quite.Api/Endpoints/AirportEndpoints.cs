using System.Security.Claims;
using System.Text.Json;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;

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

        // GET /api/airports
        group.MapGet("", (AirportView view) => Results.Ok(view.Open()))
             .WithName("GetAirports").AllowAnonymous()
             .WithSummary("The airports a visitor may choose, with what is known of each.")
             .Produces<IReadOnlyList<ActiveAirportDto>>(200);

        // GET /api/airports/active?airport=EBCI
        group.MapGet("/active", (AirportView view, Airports airports) => Results.Ok(view.Of(airports.Current)))
             .WithName("GetActiveAirport").AllowAnonymous()
             .WithSummary("The airport of the request, or the default one, with its bounding box and stations.")
             .Produces<ActiveAirportDto>(200);

        // Asked by the night agent, which has no account. It names the airports being prepared too: nothing here is secret or personal.
        group.MapGet("/recorded", (Airports airports, PointsDataService points, Microsoft.Extensions.Options.IOptions<Microsoft.AspNetCore.Http.Json.JsonOptions> json) =>
                Results.Ok(RecordedAirports.Of(airports, points, json.Value.SerializerOptions)))
             .WithName("GetRecordedAirports").AllowAnonymous().RequireRateLimiting(RateLimits.Expensive)
             .WithSummary("The airports whose flights are saved at night, with their ground map and their public stations.")
             .Produces<IReadOnlyList<RecordedAirport>>(200);

        // GET /api/airports/{icao}
        group.MapGet("/{icao}", GetByIcao)
             .WithName("GetAirportByIcao").AllowAnonymous()
             .WithSummary("Returns a single airport by its ICAO code.")
             .Produces<AirportDto>(200)
             .Produces(404);

        // Named points and routes of the airport. Their publisher restricts their redistribution: a login is not enough.
        group.MapGet("/{icao}/procedures", GetProcedures)
             .WithName("GetAirportProcedures").RequireRateLimiting(RateLimits.Expensive)
             .WithSummary("Named points, SID, STAR and approaches of an airport, for accounts with Feature.ViewAirportProcedures.")
             .Produces(200).Produces(403).Produces(404);

        group.MapPut("/{icao}/procedures", SetProcedures)
             .WithName("SetAirportProcedures").RequireAuthorization(Policies.AdminPanel)
             .WithSummary("Load the named points and routes of an airport: { fixes: [...], procedures: [...] }.")
             .Produces(200).Produces(400);

        group.MapDelete("/{icao}/procedures", DeleteProcedures)
             .WithName("DeleteAirportProcedures").RequireAuthorization(Policies.AdminPanel)
             .Produces(204).Produces(404);

        return app;
    }

    /// <summary>The permission is read in the database: taking it away stops the answer at once, whatever the token says.</summary>
    private static async Task<IResult> GetProcedures(string icao, AirportProceduresService procedures, PermissionService permissions,
        ClaimsPrincipal user, HttpContext http, CancellationToken ct)
    {
        if (!AirportProceduresService.IsIcao(icao)) return Results.NotFound();
        if (!await permissions.HasPermissionAsync(user.Id()!, PermissionCodes.ViewAirportProcedures)) return Results.Forbid();
        if (await procedures.ReadAsync(icao, ct) is not { } json) return Results.NotFound();
        http.Response.Headers.CacheControl = "private, no-store";
        return Results.Text(json, "application/json");
    }

    private static async Task<IResult> SetProcedures(string icao, HttpRequest request, AirportProceduresService procedures, Airports airports, AdminGuard guard, CancellationToken ct)
    {
        if (!AirportProceduresService.IsIcao(icao)) return Results.BadRequest(new { error = "Give the four characters of the airport." });
        if (request.ContentLength is > AirportProceduresService.MaxBytes) return Results.BadRequest(new { error = "The file is too large." });
        JsonElement file;
        try
        {
            using var body = new MemoryStream();
            var buffer = new byte[16_384];
            for (int read; (read = await request.Body.ReadAsync(buffer, ct)) > 0;)
            {
                if (body.Length + read > AirportProceduresService.MaxBytes) return Results.BadRequest(new { error = "The file is too large." });
                body.Write(buffer, 0, read);
            }
            file = JsonDocument.Parse(body.ToArray(), new JsonDocumentOptions { MaxDepth = 16 }).RootElement;
        }
        catch (JsonException) { return Results.BadRequest(new { error = "This is not JSON." }); }

        if (AirportProceduresService.Clean(file, out var error, out var fixes, out var count) is not { } json) return Results.BadRequest(new { error });
        if (airports.Find(icao) is { } airport && !AirportProceduresService.StartsAt(json, airport.Lat, airport.Lon))
            return Results.BadRequest(new { error = "The departures of this file do not start at this airport: is it the file of another one?" });
        await procedures.SaveAsync(icao, json, ct);
        guard.Done("SetAirportProcedures", icao.ToUpperInvariant(), $"{fixes} fixes, {count} procedures");
        return Results.Ok(new { fixes, procedures = count });
    }

    private static async Task<IResult> DeleteProcedures(string icao, AirportProceduresService procedures, AdminGuard guard, CancellationToken ct)
    {
        if (!AirportProceduresService.IsIcao(icao) || !await procedures.DeleteAsync(icao, ct)) return Results.NotFound();
        guard.Done("DeleteAirportProcedures", icao.ToUpperInvariant());
        return Results.NoContent();
    }

    // ── Handlers ──────────────────────────────────────────────────────────────

    private static IResult SearchAirports(
        string               q,
        AirportsDatService   airports,
        Airports             onSite,
        int                  max = 10)
    {
        if (string.IsNullOrWhiteSpace(q) || q.Length < 2)
            return Results.Ok(Array.Empty<AirportDto>());

        var results   = airports.Search(q.Trim(), Math.Clamp(max, 1, 30));
        var dtos = results.Select(r => new AirportDto(
            r.Icao, r.Iata, r.Name, r.City, r.Country, r.Lat, r.Lon,
            HasVnpFile: onSite.Find(r.Icao) is { Open: true },
            Timezone:   r.Timezone
        )).ToList();

        return Results.Ok(dtos);
    }

    private static IResult GetByIcao(
        string               icao,
        AirportsDatService   airports,
        Airports             onSite)
    {
        var record = airports.FindByIcao(icao);
        if (record is null)
            return Results.NotFound(new { error = $"Airport '{icao.ToUpperInvariant()}' not found." });

                var dto = new AirportDto(
            record.Icao, record.Iata, record.Name, record.City, record.Country,
            record.Lat, record.Lon,
            HasVnpFile: onSite.Find(record.Icao) is { Open: true },
            Timezone:   record.Timezone);
        return Results.Ok(dto);
    }
}




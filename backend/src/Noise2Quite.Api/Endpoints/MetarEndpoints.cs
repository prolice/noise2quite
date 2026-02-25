using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Endpoints;

public static class MetarEndpoints
{
    public static void MapMetarEndpoints(this WebApplication app)
    {
        var grp = app.MapGroup("/api/metar").WithTags("METAR");

        // GET /api/metar — returns the latest cached METAR observation
        grp.MapGet("/", (MetarService metar) =>
        {
            var obs = metar.Current;
            return obs is null
                ? Results.NoContent()
                : Results.Ok(obs);
        })
        .WithName("GetMetar")
        .WithSummary("Returns the latest METAR observation for the active airport.")
        .WithDescription(
            "Cached in-memory and refreshed every 15 minutes. " +
            "Returns 204 when no data has been fetched yet.")
        .Produces<MetarObservation>(200)
        .Produces(204);

        // POST /api/metar/refresh?icao=EBCI — forces an immediate refresh
        grp.MapPost("/refresh", async (MetarService metar, string? icao) =>
        {
            var obs = await metar.RefreshAsync(icao);
            return obs is null ? Results.NoContent() : Results.Ok(obs);
        })
        .WithName("RefreshMetar")
        .WithSummary("Forces an immediate METAR refresh (optionally for a specific ICAO).")
        .Produces<MetarObservation>(200)
        .Produces(204);
    }
}


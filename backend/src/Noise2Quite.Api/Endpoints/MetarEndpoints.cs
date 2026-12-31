using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Endpoints;

public static class MetarEndpoints
{
    public static void MapMetarEndpoints(this WebApplication app)
    {
        var grp = app.MapGroup("/api/metar").WithTags("METAR");

        // GET /api/metar — returns the latest cached METAR observation
        grp.MapGet("/", async (MetarService metar, CancellationToken ct) =>
        {
            var obs = await metar.ReadAsync(ct);
            return obs is null
                ? Results.NoContent()
                : Results.Ok(obs);
        })
        .WithName("GetMetar").AllowAnonymous()
        .WithSummary("Returns the latest METAR observation of the airport.")
        .WithDescription(
            "Cached in-memory and refreshed every 15 minutes. " +
            "Returns 204 when there is no observation, or only one older than 90 minutes.")
        .Produces<MetarObservation>(200)
        .Produces(204);
    }
}


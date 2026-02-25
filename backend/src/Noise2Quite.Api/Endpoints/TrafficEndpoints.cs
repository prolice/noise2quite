using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Endpoints;

/// <summary>
/// Registers all /api/traffic routes.
/// The backend acts as an authenticated proxy to the OpenSky Network API,
/// keeping credentials server-side and away from the browser.
/// </summary>
public static class TrafficEndpoints
{
    public static IEndpointRouteBuilder MapTrafficEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/traffic")
                       .WithTags("Traffic")
                       .WithOpenApi();

        // GET /api/traffic?lamin=&lomin=&lamax=&lomax=
        group.MapGet("/", GetTraffic)
             .WithName("GetTraffic")
             .WithSummary("Returns live aircraft states for the given bounding box (proxied from OpenSky).");

        // GET /api/traffic/delayed
        group.MapGet("/delayed", GetTrafficDelayed)
             .WithName("GetTrafficDelayed")
             .WithSummary("Returns aircraft states with a configurable delay (default 30 s) from the in-memory buffer.");

        return app;
    }

    // ─── Handlers ─────────────────────────────────────────────────────────────

    private static async Task<IResult> GetTraffic(
        double            lamin,
        double            lomin,
        double            lamax,
        double            lomax,
        OpenSkyService    svc,
        CancellationToken ct)
    {
        var result = await svc.GetStatesAsync(lamin, lomin, lamax, lomax, ct);

        return result is not null
            ? Results.Ok(result)
            : Results.Problem(
                title:      "OpenSky unavailable",
                detail:     "Could not retrieve traffic data from OpenSky Network.",
                statusCode: 502);
    }

    private static IResult GetTrafficDelayed(
        TrafficBufferService              buffer,
        IOptions<TrafficPollerOptions>    opts)
    {
        var delay    = TimeSpan.FromSeconds(Math.Max(1, opts.Value.DelaySeconds));
        var utcNow   = DateTime.UtcNow;
        var snapshot = buffer.GetSnapshotForDelayedView(utcNow, delay);

        if (snapshot is null)
            return Results.NoContent();   // 204 – buffer not yet warm

        var response = new DelayedTrafficResponse(
            CapturedAtUtc: snapshot.CapturedAtUtc,
            DelaySeconds:  (utcNow - snapshot.CapturedAtUtc).TotalSeconds,
            Aircraft:      snapshot.Aircraft);

        return Results.Ok(response);
    }
}


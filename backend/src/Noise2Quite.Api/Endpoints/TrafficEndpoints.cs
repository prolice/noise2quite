using Microsoft.AspNetCore.Mvc;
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
             .WithSummary("Returns aircraft states with a configurable delay (default 60 s) from the in-memory buffer.");

        // GET /api/traffic/stats
        group.MapGet("/stats", GetTrafficStats)
             .WithName("GetTrafficStats")
             .WithSummary("Returns OpenSky rate-limit state, poll counters, and trajectory cache size.");

        // GET /api/traffic/revision
        group.MapGet("/revision", (
            [FromServices] TrafficRevisionService rev) =>
        {
            return Results.Ok(new
            {
                revision     = rev.Revision,
                updatedAtUtc = rev.UpdatedAtUtc,
            });
        })
        .WithName("GetTrafficRevision")
        .WithSummary("Returns the current traffic revision number and the UTC time of the last snapshot ingest. " +
                     "Frontends use this to detect when smoothed tracks are stale and must be reloaded.");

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
        [FromServices] TrafficBufferService           buffer,
        [FromServices] IOptions<TrafficPollerOptions> opts)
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

    private static IResult GetTrafficStats(
        [FromServices] OpenSkyService          openSky,
        [FromServices] TrajectoryStoreService  trajectoryStore,
        [FromServices] TrafficBufferService    buffer)
    {
        var isLimited  = openSky.IsRateLimited;
        var retryUntil = openSky.RateLimitRetryAfterUtc;
        var lastPoll   = openSky.LastPoll;

        var allTracks  = trajectoryStore.GetAll();
        var trackedAc  = allTracks.Count;
        var totalPts   = allTracks.Values.Sum(t => { lock (t) { return t.Points.Count; } });

        var stats = new
        {
            // ── Rate-limit ─────────────────────────────────────────────────
            rateLimitRemaining       = openSky.RateLimitRemaining,
            isRateLimited            = isLimited,
            rateLimitRetryAfterUtc   = isLimited ? retryUntil.UtcDateTime : (DateTime?)null,
            retryAfterSeconds        = isLimited
                ? (int)Math.Ceiling((retryUntil - DateTimeOffset.UtcNow).TotalSeconds)
                : 0,

            // ── Poll stats ─────────────────────────────────────────────────
            lastPollUtc              = openSky.LastPollUtc,
            lastAircraftCount        = openSky.LastAircraftCount,
            totalPollCount           = openSky.TotalPollCount,

            // ── Last poll details ──────────────────────────────────────────
            lastPoll = lastPoll is null ? null : new
            {
                pollUtc               = lastPoll.PollUtc,
                rawAircraftCount      = lastPoll.RawAircraftCount,
                validAirborneCount    = lastPoll.ValidAirborneCount,
                outlierCount          = lastPoll.OutlierCount,
                onGroundCount         = lastPoll.RawAircraftCount
                                        - (lastPoll.ValidAirborneCount < 0 ? 0 : lastPoll.ValidAirborneCount)
                                        - (lastPoll.OutlierCount       < 0 ? 0 : lastPoll.OutlierCount),
                rateLimitAtPoll       = lastPoll.RateLimitRemaining,
                bbox = new
                {
                    lamin = lastPoll.Lamin,
                    lomin = lastPoll.Lomin,
                    lamax = lastPoll.Lamax,
                    lomax = lastPoll.Lomax,
                },
            },

            // ── Trajectory cache ───────────────────────────────────────────
            trackedAircraftCount     = trackedAc,
            totalCachedPositions     = totalPts,

            // ── Buffer ─────────────────────────────────────────────────────
            bufferDepth              = buffer.Count,

            // ── Timestamp ─────────────────────────────────────────────────
            serverUtc                = DateTime.UtcNow,
        };

        return Results.Ok(stats);
    }
}


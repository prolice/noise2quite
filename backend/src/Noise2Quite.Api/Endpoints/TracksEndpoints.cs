using Microsoft.AspNetCore.Mvc;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Endpoints;

/// <summary>
/// Cache-first track / trajectory API.
/// The frontend reads ONLY from these endpoints – no direct OpenSky calls.
///
///   GET /api/tracks                        – last known position of every active aircraft
///   GET /api/tracks/{icao24}               – full trajectory history (raw validated points)
///   GET /api/tracks/{icao24}/interpolated  – Catmull-Rom interpolated path at 4-second steps
///   GET /api/tracks/{icao24}/metadata      – CSV aircraft metadata (zero HTTP calls)
/// </summary>
public static class TracksEndpoints
{
    public static IEndpointRouteBuilder MapTracksEndpoints(this IEndpointRouteBuilder app)
    {
        var grp = app.MapGroup("/api/tracks");

        // ── All active aircraft (last known position) ─────────────────────────
        grp.MapGet("", ([FromServices] TrajectoryStoreService store) =>
        {
            var all = store.GetAll();
            var result = all.Values
                .Where(t => t.Points.Count > 0)
                .Select(t =>
                {
                    var last = t.Points[^1];
                    return new
                    {
                        t.Icao24,
                        t.FirstSeenUtc,
                        t.LastSeenUtc,
                        SampleCount = t.Points.Count,
                        LastPosition = new
                        {
                            last.TimestampUtc,
                            last.Lat,
                            last.Lon,
                            last.AltM,
                            last.SpeedMs,
                            last.TrackDeg,
                            last.OnGround,
                        },
                    };
                })
                .ToList();

            return Results.Ok(result);
        })
        .WithName("GetAllTracks")
        .WithSummary("Returns the last known position of every active aircraft.");

        // ── Full trajectory for one aircraft ─────────────────────────────────
        grp.MapGet("{icao24}", (
            string icao24,
            [FromServices] TrajectoryStoreService store) =>
        {
            var t = store.GetTrajectory(icao24);
            if (t is null) return Results.NotFound();

            lock (t)
            {
                return Results.Ok(new
                {
                    t.Icao24,
                    t.FirstSeenUtc,
                    t.LastSeenUtc,
                    Points = t.Points.ToList(),
                });
            }
        })
        .WithName("GetTrajectory")
        .WithSummary("Returns the full trajectory history for one aircraft.");

        // ── Interpolated path ─────────────────────────────────────────────────
        grp.MapGet("{icao24}/interpolated", (
            string icao24,
            [FromServices] TrajectoryStoreService store,
            [FromServices] TrajectoryInterpolationService interpolator,
            DateTime? from        = null,
            DateTime? to          = null,
            int       stepSeconds = 4) =>
        {
            var validPts = store.GetValidPoints(icao24);
            if (validPts.Count == 0) return Results.NotFound();

            var now     = DateTime.UtcNow;
            var fromUtc = from ?? now.AddMinutes(-5);
            var toUtc   = to   ?? now;
            var step    = TimeSpan.FromSeconds(Math.Clamp(stepSeconds, 1, 60));

            var interpolated = interpolator.Interpolate(validPts, fromUtc, toUtc, step);
            return Results.Ok(interpolated);
        })
        .WithName("GetInterpolatedTrack")
        .WithSummary("Returns a Catmull-Rom interpolated path at configurable step size.");

        // ── Aircraft metadata from CSV ────────────────────────────────────────
        grp.MapGet("{icao24}/metadata", (
            string icao24,
            [FromServices] AircraftCsvMetadataService csvMeta) =>
        {
            var meta = csvMeta.Lookup(icao24);
            return meta is null ? Results.NotFound() : Results.Ok(meta);
        })
        .WithName("GetAircraftCsvMetadata")
        .WithSummary("Returns CSV aircraft metadata (typecode, model, operator) — no OpenSky call.");

        return app;
    }
}


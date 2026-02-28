using Microsoft.AspNetCore.Mvc;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Endpoints;

/// <summary>
/// Cache-first track / trajectory API.
/// The frontend reads ONLY from these endpoints – no direct OpenSky calls.
///
/// Three position tiers are available per aircraft:
///
///   Tier 1 – Raw (30 s)
///     GET /api/tracks/{icao24}
///       Full history including outlier flags.
///
///   Tier 2 – Interpolated (4 s)
///     GET /api/tracks/{icao24}/interpolated
///       Catmull-Rom spline on raw valid (non-outlier) points.
///       Equivalent to the old /interpolated endpoint.
///
///   Tier 3 – Smooth Interpolated (4 s)  ← preferred for noise computation
///     GET /api/tracks/{icao24}/interpolated/smooth
///       Catmull-Rom spline on Gaussian + Chaikin pre-smoothed points.
///       Highest physical accuracy; used by the noise pipeline.
///
/// Additional endpoints:
///   GET /api/tracks                            – last known position of every active aircraft
///   GET /api/tracks/{icao24}/metadata          – CSV aircraft metadata (zero HTTP calls)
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

        // ── Tier 1: Full raw trajectory (30 s) ───────────────────────────────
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
                    Tier   = nameof(PositionTier.Raw),
                    Points = t.Points.ToList(),
                });
            }
        })
        .WithName("GetTrajectory")
        .WithSummary("Tier 1 – Raw (30 s): full trajectory history for one aircraft.");

        // ── Tier 2: Interpolated (4 s, no pre-smoothing) ─────────────────────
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

            var interpolated = interpolator.Interpolate(
                validPts, fromUtc, toUtc, step, PositionTier.Interpolated);

            return Results.Ok(new
            {
                Icao24  = icao24.ToUpperInvariant(),
                Tier    = nameof(PositionTier.Interpolated),
                Quality = TrajectoryInterpolationService.ComputeQuality(validPts).ToString(),
                Points  = interpolated,
            });
        })
        .WithName("GetInterpolatedTrack")
        .WithSummary("Tier 2 – Interpolated (4 s): Catmull-Rom on raw valid points.");

        // ── Tier 3: Smooth Interpolated (4 s, Gaussian + Chaikin) ────────────
        grp.MapGet("{icao24}/interpolated/smooth", (
            string icao24,
            [FromServices] TrajectoryStoreService store,
            DateTime? from        = null,
            DateTime? to          = null,
            int       stepSeconds = 4) =>
        {
            var now     = DateTime.UtcNow;
            var fromUtc = from ?? now.AddMinutes(-5);
            var toUtc   = to   ?? now;
            var step    = TimeSpan.FromSeconds(Math.Clamp(stepSeconds, 1, 60));

            var interpolated = store.GetSmoothedInterpolatedPoints(icao24, fromUtc, toUtc, step);
            if (interpolated.Count == 0) return Results.NotFound();

            // Quality is derived from the smoothed source length
            var t = store.GetTrajectory(icao24);
            var quality = t?.SmoothedPoints is { Count: > 0 }
                ? TrajectoryInterpolationService.ComputeQuality(t.SmoothedPoints).ToString()
                : TrackQuality.Poor.ToString();

            return Results.Ok(new
            {
                Icao24  = icao24.ToUpperInvariant(),
                Tier    = nameof(PositionTier.SmoothedInterpolated),
                Quality = quality,
                Points  = interpolated,
            });
        })
        .WithName("GetSmoothedInterpolatedTrack")
        .WithSummary("Tier 3 – Smooth Interpolated (4 s): Catmull-Rom on Gaussian+Chaikin pre-smoothed points. Preferred for noise computation.");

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


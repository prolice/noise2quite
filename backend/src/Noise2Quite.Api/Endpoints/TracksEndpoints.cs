using System.Diagnostics;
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
///       Catmull-Rom spline on Gaussian pre-smoothed points.
///       Highest physical accuracy; used by the noise pipeline.
///
/// Additional endpoints:
///   GET /api/tracks                            – last known position of every active aircraft
///   GET /api/tracks/{icao24}/metadata          – CSV aircraft metadata (zero HTTP calls)
///
/// Provenance:
///   Both interpolated endpoints accept an optional ?useCase= query parameter
///   (FollowLive | FullTrack) so the debug layer can distinguish the two
///   pipeline paths in /api/debug/aircraft/{icao24}/points-diagnostics.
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
        .WithName("GetAllTracks").AllowAnonymous()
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
        .WithName("GetTrajectory").AllowAnonymous()
        .WithSummary("Tier 1 – Raw (30 s): full trajectory history for one aircraft.");

        // ── Tier 2: Interpolated (4 s, no pre-smoothing) ─────────────────────
        grp.MapGet("{icao24}/interpolated", (
            string icao24,
            [FromServices] TrajectoryStoreService store,
            [FromServices] PointsProvenanceService provenance,
            DateTime? from        = null,
            DateTime? to          = null,
            int       stepSeconds = 4,
            string?   useCase     = null) =>
        {
            var now     = DateTime.UtcNow;
            var fromUtc = from ?? now.AddMinutes(-5);
            var toUtc   = to   ?? now;
            var step    = TimeSpan.FromSeconds(Math.Clamp(stepSeconds, 1, 60));
            var uc      = ParseUseCase(useCase);

            var sw = Stopwatch.StartNew();
            var interpolated = store.GetInterpolatedPoints(icao24, fromUtc, toUtc, step);
            sw.Stop();

            if (interpolated.Count == 0) return Results.NotFound();

            var t = store.GetTrajectory(icao24);
            var quality = t is not null
                ? TrajectoryInterpolationService.ComputeQuality(
                    t.ValidPoints ?? (IReadOnlyList<TrajectoryPoint>)[]).ToString()
                : TrackQuality.Poor.ToString();

            // ── Record provenance trace ───────────────────────────────────────
            if (uc != TrackUseCase.Unknown)
            {
                int sourceCount = 0;
                if (t is not null) lock (t) { sourceCount = t.ValidPoints?.Count ?? 0; }
                provenance.Record(BuildTrace(
                    icao24, uc,
                    entryMethod: "GetInterpolatedTrack",
                    route:       "/api/tracks/{icao24}/interpolated",
                    tierServed:  interpolated[0].Tier.ToString(),
                    fallback:    string.Empty,
                    fromUtc, toUtc, stepSeconds,
                    sourceCount, interpolated, sw.ElapsedMilliseconds));
            }

            return Results.Ok(new
            {
                Icao24  = icao24.ToUpperInvariant(),
                Tier    = interpolated[0].Tier.ToString(),
                Quality = quality,
                Points  = interpolated,
            });
        })
        .WithName("GetInterpolatedTrack").RequireRateLimiting(RateLimits.Expensive).AllowAnonymous()
        .WithSummary("Tier 2 – Interpolated (4 s): Hermite curve on valid (non-smoothed) points.");

        // ── Tier 3: Smooth Interpolated (4 s, Gaussian) ────────────
        grp.MapGet("{icao24}/interpolated/smooth", (
            string icao24,
            [FromServices] TrajectoryStoreService store,
            [FromServices] PointsProvenanceService provenance,
            [FromServices] TrafficRevisionService revisionSvc,
            HttpContext httpContext,
            DateTime? from        = null,
            DateTime? to          = null,
            DateTime? since       = null,
            int       stepSeconds = 4,
            string?   useCase     = null) =>
        {
            var now     = DateTime.UtcNow;
            // ?since= provides incremental fetch: only return points newer than 'since'.
            // When ?since= is provided it overrides ?from= for the lower bound.
            var fromUtc = since?.ToUniversalTime() ?? from ?? now.AddMinutes(-5);
            var toUtc   = to   ?? now;
            var step    = TimeSpan.FromSeconds(Math.Clamp(stepSeconds, 1, 60));
            var uc      = ParseUseCase(useCase);

            var currentRevision = revisionSvc.Revision;

            // Always attach the revision header so the frontend can detect staleness
            // even when comparing X-Traffic-Revision across calls.
            httpContext.Response.Headers["X-Traffic-Revision"] = currentRevision.ToString();

            var sw = Stopwatch.StartNew();
            var interpolated = store.GetSmoothedInterpolatedPoints(icao24, fromUtc, toUtc, step);
            sw.Stop();

            if (interpolated.Count == 0)
            {
                // Tier 3 unavailable — record the miss before returning
                if (uc != TrackUseCase.Unknown)
                {
                    provenance.Record(BuildTrace(
                        icao24, uc,
                        entryMethod: "GetSmoothedInterpolatedTrack",
                        route:       "/api/tracks/{icao24}/interpolated/smooth",
                        tierServed:  nameof(PositionTier.SmoothedInterpolated),
                        fallback:    "Empty result — smoothed points not yet built",
                        fromUtc, toUtc, stepSeconds,
                        sourceCount: 0,
                        points: [],
                        durationMs: sw.ElapsedMilliseconds));
                }
                return Results.NotFound();
            }

            var t = store.GetTrajectory(icao24);
            var quality = t?.SmoothedPoints is { Count: > 0 }
                ? TrajectoryInterpolationService.ComputeQuality(t.SmoothedPoints).ToString()
                : TrackQuality.Poor.ToString();

            // ── Record provenance trace ───────────────────────────────────────
            if (uc != TrackUseCase.Unknown)
            {
                int sourceCount = 0;
                if (t is not null) lock (t) { sourceCount = t.SmoothedPoints?.Count ?? 0; }
                provenance.Record(BuildTrace(
                    icao24, uc,
                    entryMethod: "GetSmoothedInterpolatedTrack",
                    route:       "/api/tracks/{icao24}/interpolated/smooth",
                    tierServed:  interpolated[0].Tier.ToString(),
                    fallback:    string.Empty,
                    fromUtc, toUtc, stepSeconds,
                    sourceCount, interpolated, sw.ElapsedMilliseconds));
            }

            return Results.Ok(new
            {
                Icao24    = icao24.ToUpperInvariant(),
                Tier      = interpolated[0].Tier.ToString(),
                Quality   = quality,
                // Revision number at the time this track was built.
                // Frontend caches tracks by (icao24, stepSeconds, revision).
                Revision  = currentRevision,
                Points    = interpolated,
            });
        })
        .WithName("GetSmoothedInterpolatedTrack").RequireRateLimiting(RateLimits.Expensive).AllowAnonymous()
        .WithSummary("Tier 3 – Smooth Interpolated (4 s): Hermite curve on Gaussian pre-smoothed points. Preferred for noise computation.");

        // ── Aircraft metadata from CSV ────────────────────────────────────────
        grp.MapGet("{icao24}/metadata", (
            string icao24,
            [FromServices] AircraftCsvMetadataService csvMeta) =>
        {
            var meta = csvMeta.Lookup(icao24);
            return meta is null ? Results.NotFound() : Results.Ok(meta);
        })
        .WithName("GetAircraftCsvMetadata").AllowAnonymous()
        .WithSummary("Returns CSV aircraft metadata (typecode, model, operator) — no OpenSky call.");

        return app;
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private static TrackUseCase ParseUseCase(string? raw)
        => raw?.Trim() switch
        {
            "FollowLive" => TrackUseCase.FollowLive,
            "FullTrack"  => TrackUseCase.FullTrack,
            _            => TrackUseCase.Unknown,
        };

    private static PointsPipelineTrace BuildTrace(
        string                          icao24,
        TrackUseCase                    useCase,
        string                          entryMethod,
        string                          route,
        string                          tierServed,
        string                          fallback,
        DateTime                        fromUtc,
        DateTime                        toUtc,
        int                             stepSeconds,
        int                             sourceCount,
        IReadOnlyList<InterpolatedPoint> points,
        long                            durationMs)
    {
        var windowSec = (toUtc - fromUtc).TotalSeconds;

        // Gap statistics from output points
        double gapAvg = 0, gapMax = 0;
        if (points.Count >= 2)
        {
            var gaps = new List<double>(points.Count - 1);
            for (var i = 1; i < points.Count; i++)
                gaps.Add((points[i].TimestampUtc - points[i - 1].TimestampUtc).TotalSeconds);
            gapAvg = gaps.Average();
            gapMax = gaps.Max();
        }

        double idealPoints = windowSec / stepSeconds;
        double ratio       = idealPoints > 0 ? points.Count / idealPoints : 0;

        var first5 = points.Take(5)
            .Select(p => new PointSample(p.TimestampUtc, p.Lat, p.Lon, p.AltM))
            .ToArray();
        var last5  = points.TakeLast(5)
            .Select(p => new PointSample(p.TimestampUtc, p.Lat, p.Lon, p.AltM))
            .ToArray();

        return new PointsPipelineTrace(
            Icao24:                icao24.Trim().ToLowerInvariant(),
            UseCase:               useCase,
            CapturedAtUtc:         DateTime.UtcNow,
            EntryClass:            "TracksEndpoints",
            EntryMethod:           entryMethod,
            HttpRoute:             route,
            WindowFrom:            fromUtc,
            WindowTo:              toUtc,
            WindowSec:             Math.Round(windowSec, 1),
            StepSeconds:           stepSeconds,
            TierServed:            tierServed,
            TierFallbackReason:    fallback,
            SourceRawCount:        sourceCount,
            PointsOut:             points.Count,
            InterpolationRatioOut: Math.Round(ratio, 3),
            GapAvgSec:             Math.Round(gapAvg, 2),
            GapMaxSec:             Math.Round(gapMax, 2),
            DurationMs:            durationMs,
            FirstPointUtc:         points.Count > 0 ? points[0].TimestampUtc : null,
            LastPointUtc:          points.Count > 0 ? points[^1].TimestampUtc : null,
            SampleFirst5:          first5,
            SampleLast5:           last5
        );
    }
}

using Microsoft.AspNetCore.Mvc;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Endpoints;

/// <summary>
/// Development/debug endpoints for track-pipeline diagnostics.
///
/// Security: available only when the application is running in the
/// Development environment (IsDevelopment == true).  All endpoints
/// are registered under /api/debug/… and require no authentication —
/// they contain no PII and expose only aggregate metrics.
///
/// Endpoints:
///   GET /api/debug/aircraft/{icao24}/track-diagnostics
///       → Latest IngestDiagnosticsSnapshot for one aircraft
///
///   GET /api/debug/tracks/stats?windowSec=600
///       → AggregatedTrackStats over the rolling window
///
///   GET /api/debug/aircraft/{icao24}/points-diagnostics
///       → PointsDiagnostics: follow trace + full-track trace + divergence analysis
/// </summary>
public static class DebugEndpoints
{
    public static IEndpointRouteBuilder MapDebugEndpoints(this IEndpointRouteBuilder app)
    {
        // Only register in Development — zero footprint in Production.
        // The ambient IWebHostEnvironment is available via IApplicationBuilder.
        var env = app.ServiceProvider.GetRequiredService<IWebHostEnvironment>();
        if (!env.IsDevelopment())
            return app;

        var grp = app.MapGroup("/api/debug").WithTags("Debug")
                     .RequireAuthorization(Policies.DebugMode);

        // ── Per-aircraft diagnostics ──────────────────────────────────────────
        grp.MapGet("aircraft/{icao24}/track-diagnostics", (
            string icao24,
            [FromServices] TrackDiagnosticsService diag) =>
        {
            var snap = diag.GetLatest(icao24.Trim().ToLowerInvariant());
            if (snap is null)
                return Results.NotFound(new { message = $"No diagnostics recorded yet for {icao24}." });

            return Results.Ok(MapToDto(snap));
        })
        .WithName("GetAircraftTrackDiagnostics")
        .WithSummary("Returns the most recent track-pipeline diagnostics for one aircraft.");

        // ── Global aggregated stats ───────────────────────────────────────────
        grp.MapGet("tracks/stats", (
            [FromServices] TrackDiagnosticsService diag,
            int windowSec = 600) =>
        {
            var clamped = Math.Clamp(windowSec, 30, 3_600);
            return Results.Ok(diag.GetAggregated(clamped));
        })
        .WithName("GetGlobalTrackStats")
        .WithSummary("Returns aggregated track-pipeline statistics over a rolling time window (default 10 min).");

        // ── Points provenance + divergence ────────────────────────────────────
        grp.MapGet("aircraft/{icao24}/points-diagnostics", (
            string icao24,
            [FromServices] PointsProvenanceService provenance) =>
        {
            var (follow, full, div) = provenance.GetDiagnostics(icao24.Trim().ToLowerInvariant());

            if (follow is null && full is null)
                return Results.NotFound(new
                {
                    message = $"No points-provenance traces recorded yet for {icao24.ToUpperInvariant()}. " +
                              "Wait for the next poll cycle and ensure ?useCase= is sent by the frontend.",
                });

            return Results.Ok(new
            {
                aircraftId    = icao24.ToUpperInvariant(),
                capturedAtUtc = DateTime.UtcNow,
                follow        = follow  is null ? null : MapTrace(follow),
                full          = full    is null ? null : MapTrace(full),
                divergence    = div     is null ? null : MapDivergence(div),
            });
        })
        .WithName("GetPointsDiagnostics")
        .WithSummary("Returns follow-live vs full-track pipeline traces and divergence analysis for one aircraft.");

        return app;
    }

    // ── DTO mapping (avoids exposing the internal record shape directly) ──────

    private static object MapToDto(IngestDiagnosticsSnapshot s) => new
    {
        aircraftId    = s.Icao24.ToUpperInvariant(),
        capturedAtUtc = s.CapturedAtUtc,

        tierChosen = s.TierChosen,
        tierLabel  = s.TierLabel,

        tierDecision = new
        {
            reasons  = s.TierReasons,
            checks   = BuildChecks(s),
            thresholds = new
            {
                maxSpeedMs        = 350.0,
                maxAltitudeM      = 15_000.0,
                maxPositionJumpKm = 50.0,
                minPointsForTier3 = 2,
                minPointsForTier2 = 1,
            },
        },

        inputs = new
        {
            rawPointsTotal    = s.RawPointsTotal,
            validPointsCount  = s.ValidPointsCount,
            smoothedPointsCount = s.SmoothedPointsCount,
            coverageWindowSec = s.CoverageWindowSec,
        },

        outliers = new
        {
            total        = s.OutliersRejected,
            altCeiling   = s.OutliersAltCeiling,
            speedCeiling = s.OutliersSpeedCeiling,
            positionJump = s.OutliersPositionJump,
            onGround     = s.OutliersOnGround,
        },

        gaps = new
        {
            avgSec = s.GapAvgSec,
            p50Sec = s.GapP50Sec,
            p90Sec = s.GapP90Sec,
            maxSec = s.GapMaxSec,
        },

        interpolation = new
        {
            ratio             = s.InterpolationRatio,
            smoothingApplied  = s.SmoothingApplied,
            smoothingAlgo     = s.SmoothingAlgorithm,
            chaikinIterations = s.ChaikinIterations,
            gaussianWeights   = s.GaussianWeights,
        },

        performance = new
        {
            processingMs = s.ProcessingMs,
        },
    };

    private static object[] BuildChecks(IngestDiagnosticsSnapshot s)
    {
        return
        [
            new { name = "HasRawPoints",       pass = s.RawPointsTotal > 0,
                  details = $"{s.RawPointsTotal} raw ADS-B sample(s) in sliding window" },

            new { name = "HasValidPoints",     pass = s.ValidPointsCount > 0,
                  details = $"{s.ValidPointsCount} non-outlier, airborne point(s)" },

            new { name = "OutliersAcceptable", pass = s.OutliersRejected == 0,
                  details = $"{s.OutliersRejected} outlier(s) filtered (alt={s.OutliersAltCeiling} speed={s.OutliersSpeedCeiling} jump={s.OutliersPositionJump})" },

            new { name = "SmoothedAvailable",  pass = s.SmoothedPointsCount >= 2,
                  details = $"{s.SmoothedPointsCount} Gaussian smoothed point(s) produced (need ≥2)" },

            new { name = "GapAcceptable",      pass = s.GapMaxSec <= 120,
                  details = $"max gap {s.GapMaxSec:F1}s, avg {s.GapAvgSec:F1}s, p90 {s.GapP90Sec:F1}s" },

            new { name = "CoverageAdequate",   pass = s.CoverageWindowSec >= 60,
                  details = $"track spans {s.CoverageWindowSec:F0}s" },
        ];
    }

    private static object MapTrace(PointsPipelineTrace t) => new
    {
        useCase          = t.UseCase.ToString(),
        capturedAtUtc    = t.CapturedAtUtc,
        entryPoint = new
        {
            entryClass  = t.EntryClass,
            entryMethod = t.EntryMethod,
            httpRoute   = t.HttpRoute,
        },
        parameters = new
        {
            windowFrom  = t.WindowFrom,
            windowTo    = t.WindowTo,
            windowSec   = t.WindowSec,
            stepSeconds = t.StepSeconds,
        },
        tierServed           = t.TierServed,
        tierFallbackReason   = t.TierFallbackReason,
        metrics = new
        {
            sourceRawCount        = t.SourceRawCount,
            pointsOut             = t.PointsOut,
            interpolationRatioOut = t.InterpolationRatioOut,
            gapAvgSec             = t.GapAvgSec,
            gapMaxSec             = t.GapMaxSec,
            durationMs            = t.DurationMs,
            firstPointUtc         = t.FirstPointUtc,
            lastPointUtc          = t.LastPointUtc,
        },
        sampleFirst5 = t.SampleFirst5.Select(MapSample),
        sampleLast5  = t.SampleLast5.Select(MapSample),
    };

    private static object MapSample(PointSample s) => new
    {
        timestampUtc = s.TimestampUtc,
        lat          = s.Lat,
        lon          = s.Lon,
        altM         = s.AltM,
    };

    private static object MapDivergence(TracesDivergence d) => new
    {
        sourcesDiffer       = d.SourcesDiffer,
        entryPointsDiffer   = d.EntryPointsDiffer,
        windowsDiffer       = d.WindowsDiffer,
        followWindowSec     = d.FollowWindowSec,
        fullTrackWindowSec  = d.FullTrackWindowSec,
        stepsDiffer         = d.StepsDiffer,
        followStep          = d.FollowStep,
        fullTrackStep       = d.FullTrackStep,
        densityDiffers      = d.DensityDiffers,
        followPointsOut     = d.FollowPointsOut,
        fullTrackPointsOut  = d.FullTrackPointsOut,
        maxDistanceM        = d.MaxDistanceM,
        meanDistanceM       = d.MeanDistanceM,
        pointsAboveThreshold = d.PointsAboveThreshold,
        thresholdM          = d.ThresholdM,
        worstPoint = d.WorstTimestampUtc is null ? null : new
        {
            timestampUtc = d.WorstTimestampUtc,
            followLat    = d.WorstFollowLat,
            followLon    = d.WorstFollowLon,
            fullLat      = d.WorstFullLat,
            fullLon      = d.WorstFullLon,
            deltaM       = d.WorstDeltaM,
        },
        samples = new
        {
            followFirst5 = d.FollowFirst5.Select(MapSample),
            followLast5  = d.FollowLast5.Select(MapSample),
            fullFirst5   = d.FullFirst5.Select(MapSample),
            fullLast5    = d.FullLast5.Select(MapSample),
        },
    };
}





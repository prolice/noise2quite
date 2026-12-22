using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
namespace Noise2Quite.Api.Endpoints;
public static class PointsEndpoints
{
    public static IEndpointRouteBuilder MapPointsEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/points").WithTags("Points");
        group.MapGet("/", GetAllPoints)
             .WithName("GetPoints")
             .WithSummary("GeoJSON FeatureCollection of all virtual noise measurement points.");
        group.MapGet("/{id}", GetPointById)
             .WithName("GetPointById")
             .WithSummary("Single point as a GeoJSON Feature.")
             .Produces<GeoJsonFeature<PointProperties>>(200).Produces(404);
        group.MapGet("/{id}/noise", GetPointNoise)
             .WithName("GetPointNoise")
             .WithSummary("Latest energetic noise level (Lp dB) at a virtual noise point.")
             .Produces<PointNoiseResponse>(200).Produces(204).Produces(404);
        group.MapGet("/{id}/history", GetPointHistory)
             .WithName("GetPointNoiseHistory")
             .WithSummary("All noise observations for this point over the last 24 hours.")
             .Produces<PointNoiseHistoryResponse>(200).Produces(404);
        group.MapGet("/noise", GetAllPointsNoise)
             .WithName("GetAllPointsNoise")
             .WithSummary("Latest noise level for every virtual noise point (dashboard overview).")
             .Produces<IReadOnlyList<PointNoiseResponse>>(200);

        // GET /api/points/noise/live
        // Lightweight endpoint for 1-second frontend polling.
        // Returns only pointId + lpTotal_dB + aircraftCount + capturedAtUtc.
        // No contribution detail — keeps payload tiny (~500 bytes for 19 points).
        group.MapGet("/noise/live", GetAllPointsNoiseLive)
             .WithName("GetAllPointsNoiseLive")
             .WithSummary("Sub-second live Lp snapshot for all points — optimised for 1 s frontend polling.")
             .Produces<IReadOnlyList<PointNoiseLiveItem>>(200);
        // POST /api/points/noise/compute
        // Client-driven: frontend sends exact visible aircraft positions,
        // backend computes noise from those positions and returns immediately.
        // No state stored — pure compute, synchronised with what the user sees.
        group.MapPost("/noise/compute", ComputeFromVisible)
             .WithName("ComputeNoiseFromVisible")
             .WithSummary("Compute per-point noise from exact visible aircraft positions (client-driven, 1 Hz).")
             .Produces<IReadOnlyList<PointNoiseLiveItem>>(200)
             .Produces(400);

        // POST /api/points/noise/debug
        // Returns a full step-by-step acoustic trace for one aircraft + one VNP.
        group.MapPost("/noise/debug", ComputeDebugTrace)
             .WithName("ComputeNoiseDebugTrace")
             .WithSummary("Step-by-step noise calculation trace for one aircraft → one VNP pair.")
             .Produces<NoiseDebugResult>(200)
             .Produces(400).Produces(404);

        // ── VNP CRUD admin endpoints ───────────────────────────────────────
        // GET  /api/points/admin         – all points including disabled
        // POST /api/points/admin         – create new point
        // PUT  /api/points/admin/{id}    – update existing point
        // DELETE /api/points/admin/{id}  – delete point
        var admin = app.MapGroup("/api/points/admin").WithTags("Points Admin");

        admin.MapGet("/", GetAllRaw)
             .WithName("GetAllPointsAdmin")
             .RequireAuthorization("AdminPanel")
             .WithSummary("All virtual noise points including disabled ones (for admin CRUD).")
             .Produces<IReadOnlyList<VirtualNoisePoint>>(200);

        admin.MapPost("/", CreatePoint)
             .WithName("CreatePoint")
             .RequireAuthorization("CreateVnp")
             .WithSummary("Create a new virtual noise point and persist to JSON.")
             .Produces<VirtualNoisePoint>(201).Produces(409);

        admin.MapPut("/{id}", UpdatePoint)
             .WithName("UpdatePoint")
             .RequireAuthorization("EditVnp")
             .WithSummary("Update an existing virtual noise point and persist to JSON.")
             .Produces<VirtualNoisePoint>(200).Produces(404);

        admin.MapDelete("/{id}", DeletePoint)
             .WithName("DeletePoint")
             .RequireAuthorization("DeleteVnp")
             .WithSummary("Delete a virtual noise point and persist to JSON.")
             .Produces(204).Produces(404);

        return app;
    }
    private static IResult GetAllPoints(PointsDataService svc)
        => Results.Ok(svc.GetFeatureCollection());
    private static IResult GetPointById(string id, PointsDataService svc)
    {
        var f = svc.GetById(id);
        return f is not null ? Results.Ok(f) : Results.NotFound();
    }
    private static IResult GetPointNoise(
        string id,
        PointsDataService           pointsSvc,
        NoiseHistoryService         historySvc,
        VirtualNoiseComputerService computerSvc)
    {
        var f = pointsSvc.GetById(id);
        if (f is null) return Results.NotFound();

        // Use the 15s observation that carries full per-aircraft contributions
        // (the 1Hz path stores lightweight frames with empty contributions).
        var latest = historySvc.GetLatestWithContributions(id);
        var radius = computerSvc.GetInfluenceRadius(id);
        var response = new PointNoiseResponse(
            PointId:           id,
            PointName:         f.Properties.Name,
            InfluenceRadiusKm: radius,
            Latest:            latest,
            ObservationCount:  historySvc.GetHistory(id).Count);
        return latest is not null ? Results.Ok(response) : Results.NoContent();
    }
    private static IResult GetPointHistory(
        string id,
        PointsDataService           pointsSvc,
        NoiseHistoryService         historySvc,
        VirtualNoiseComputerService computerSvc)
    {
        var f = pointsSvc.GetById(id);
        if (f is null) return Results.NotFound();
        return Results.Ok(new PointNoiseHistoryResponse(
            PointId:           id,
            PointName:         f.Properties.Name,
            InfluenceRadiusKm: computerSvc.GetInfluenceRadius(id),
            Observations:      historySvc.GetHistory(id)));
    }
    private static IResult GetAllPointsNoise(
        PointsDataService           pointsSvc,
        NoiseHistoryService         historySvc,
        VirtualNoiseComputerService computerSvc)
    {
        var fc      = pointsSvc.GetFeatureCollection();
        var results = fc.Features.Select(f =>
        {
            var id = f.Properties.Id;
            // GetLatestWithContributions returns the 15s observation with full aircraft list
            return new PointNoiseResponse(
                PointId:           id,
                PointName:         f.Properties.Name,
                InfluenceRadiusKm: computerSvc.GetInfluenceRadius(id),
                Latest:            historySvc.GetLatestWithContributions(id),
                ObservationCount:  historySvc.GetHistory(id).Count);
        }).ToList();
        return Results.Ok(results);
    }

    private static IResult GetAllPointsNoiseLive(NoiseHistoryService historySvc)
    {
        var frame = historySvc.LiveFrame;
        if (frame is null || frame.Items.Count == 0)
            return Results.NoContent();
        return Results.Ok(frame.Items);
    }

    /// <summary>POST /api/points/noise/compute — client-driven exact-position compute.</summary>
    /// <remarks>
    /// In addition to returning the per-point live items, this endpoint also
    /// stores the computed results into <see cref="NoiseHistoryService"/> so the
    /// 24h history graph is always driven by the same positions the frontend renders
    /// (interpolated/dead-reckoned client positions), keeping the history consistent
    /// with the live gauge and the Aircraft list in the popup.
    /// </remarks>
    private static async Task<IResult> ComputeFromVisible(
        NoiseComputeRequest         req,
        VirtualNoiseComputerService computerSvc,
        NoiseTrafficSampler         sampler,
        IOptions<TrafficPollerOptions> opts,
        NoiseHistoryService         historySvc,
        TrafficBufferService        buffer,
        CancellationToken           ct)
    {
        if (req is null)
            return Results.BadRequest(new { error = "Request body is required." });
        // An empty list is valid: the points go back to "no aircraft".
        var visible = req.Aircraft ?? [];

        // The positions sent are those of the display time.
        var utcNow     = DateTime.UtcNow;
        var displayUtc = utcNow - opts.Value.DisplayDelay;

        // The map does not draw aircraft that are taking off: add them, at the display time.
        var sent       = visible.Select(a => a.Icao24).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var departures = sampler.DeparturesAt(displayUtc)
            .Where(a => !sent.Contains(a.Icao24))
            .Select(a => new VisibleAircraftPosition(
                a.Icao24, a.Callsign, a.Latitude!.Value, a.Longitude!.Value, a.BaroAltitude,
                a.TrueTrack, a.Velocity, a.OnGround, a.VerticalRate, a.TakeoffRoll));

        var items = await computerSvc.ComputeFromVisibleAsync(displayUtc, [.. visible, .. departures], ct)
            .ConfigureAwait(false);

        // No aircraft because OpenSky has stopped answering: that is not silence.
        if (visible.Count == 0 && buffer.GetSnapshotForDelayedView(utcNow, opts.Value.DisplayDelay) is null)
            return Results.Ok(items);

        // ── Persist into history using the same positions that drive the gauge ──
        // We store a LIGHTWEIGHT observation (no contributions) into the history ring
        // buffer to avoid 1 Hz × full contributions inflating memory.  The full
        // contributions are kept only in the latest-with-contributions slot so the
        // Aircraft tab always shows the most recent in-range aircraft.
        foreach (var item in items)
        {
            var obsWithContribs = new NoiseObservation(
                CapturedAtUtc:  displayUtc,
                LpTotal_dB:     item.LpTotal_dB,
                AircraftCount:  item.AircraftCount,
                Contributions:  item.Contributions ?? []);
            historySvc.Push(item.PointId, obsWithContribs);
        }

        return Results.Ok(items);
    }

    /// <summary>POST /api/points/noise/debug — full step-by-step trace for one aircraft + one VNP.</summary>
    private static async Task<IResult> ComputeDebugTrace(
        NoiseDebugRequest           req,
        VirtualNoiseComputerService computerSvc,
        CancellationToken           ct)
    {
        if (req?.Aircraft is null || string.IsNullOrWhiteSpace(req.PointId))
            return Results.BadRequest("Aircraft and PointId are required.");

        var result = await computerSvc.ComputeDebugAsync(req.Aircraft, req.PointId, ct)
            .ConfigureAwait(false);
        return result is not null ? Results.Ok(result) : Results.NotFound($"Point '{req.PointId}' not found, or altitude of the aircraft unknown.");
    }

    // ── VNP CRUD handlers ─────────────────────────────────────────────────────

    private static IResult GetAllRaw(PointsDataService svc)
        => Results.Ok(svc.GetAllRaw());

    private static IResult CreatePoint(VirtualNoisePoint point, PointsDataService svc)
    {
        if (string.IsNullOrWhiteSpace(point.Id) || string.IsNullOrWhiteSpace(point.Name))
            return Results.BadRequest("Id and Name are required.");
        return svc.Create(point)
            ? Results.Created($"/api/points/{point.Id}", point)
            : Results.Conflict($"A point with id '{point.Id}' already exists.");
    }

    private static IResult UpdatePoint(string id, VirtualNoisePoint point, PointsDataService svc)
    {
        var toUpdate = point with { Id = id };
        return svc.Update(toUpdate) ? Results.Ok(toUpdate) : Results.NotFound();
    }

    private static IResult DeletePoint(string id, PointsDataService svc)
        => svc.Delete(id) ? Results.NoContent() : Results.NotFound();
}

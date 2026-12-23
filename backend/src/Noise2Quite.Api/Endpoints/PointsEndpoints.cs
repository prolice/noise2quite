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
             .WithSummary("Noise of the last 24 hours at this point: ?from=&to= (UTC), ?resolution= step in seconds (10 to 3600, default 60).")
             .Produces<PointNoiseHistoryResponse>(200).Produces(400).Produces(404);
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
        string id, PointsDataService points, NoiseHistoryService history, LiveNoiseService noise)
    {
        var f = points.GetById(id);
        if (f is null) return Results.NotFound();
        var response = ToResponse(f.Properties, history, noise.FrameShownAt(DateTime.UtcNow));
        return response.Latest is not null ? Results.Ok(response) : Results.NoContent();
    }

    private static IResult GetPointHistory(
        string id, PointsDataService points, NoiseHistoryService history,
        DateTimeOffset? from = null, DateTimeOffset? to = null, int resolution = 60)
    {
        var f = points.GetById(id);
        if (f is null) return Results.NotFound();

        var toUtc   = to?.UtcDateTime   ?? DateTime.UtcNow;
        var fromUtc = from?.UtcDateTime ?? toUtc.AddHours(-24);
        if (fromUtc >= toUtc) return Results.BadRequest("'from' must be before 'to'.");

        var step = Math.Clamp(resolution, NoiseHistoryService.SlotSeconds, 3600);
        step -= step % NoiseHistoryService.SlotSeconds;
        var (steps, statistics) = history.GetHistory(id, fromUtc, toUtc, step);
        return Results.Ok(new PointNoiseHistoryResponse(
            id, f.Properties.Name, f.Properties.InfluenceRadiusKm, step, steps, statistics));
    }

    private static IResult GetAllPointsNoise(
        PointsDataService points, NoiseHistoryService history, LiveNoiseService noise)
    {
        var frame = noise.FrameShownAt(DateTime.UtcNow);
        return Results.Ok(points.GetFeatureCollection().Features
            .Select(f => ToResponse(f.Properties, history, frame)).ToList());
    }

    private static PointNoiseResponse ToResponse(PointProperties point, NoiseHistoryService history, NoiseFrame? shown)
    {
        var item = shown?.Items.FirstOrDefault(i => string.Equals(i.PointId, point.Id, StringComparison.OrdinalIgnoreCase));
        return new PointNoiseResponse(
            point.Id, point.Name, point.InfluenceRadiusKm,
            item is null ? null : new NoiseObservation(item.CapturedAtUtc, item.LpTotal_dB, item.AircraftCount, item.Contributions ?? []),
            history.GetCount(point.Id));
    }

    private static IResult GetAllPointsNoiseLive(LiveNoiseService noise)
    {
        var frame = noise.FrameShownAt(DateTime.UtcNow);
        if (frame is null || frame.Items.Count == 0)
            return Results.NoContent();
        return Results.Ok(frame.Items);
    }

    /// <summary>POST /api/points/noise/compute — client-driven exact-position compute.</summary>
    private static IResult ComputeFromVisible(
        NoiseComputeRequest         req,
        VirtualNoiseComputerService computerSvc,
        NoiseTrafficSampler         sampler,
        IOptions<TrafficPollerOptions> opts)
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
            .Concat(visible.Select(a => new AircraftState(
                a.Icao24, a.Callsign, null, a.Longitude, a.Latitude, a.BaroAltitude,
                a.Velocity, a.TrueTrack, a.OnGround, a.VerticalRate, TakeoffRoll: a.TakeoffRoll)));

        var items = computerSvc.Compute([(displayUtc, departures.ToList())])[0].Items;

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

    private static IResult CreatePoint(VirtualNoisePoint point, PointsDataService svc, LiveNoiseService noise)
    {
        if (string.IsNullOrWhiteSpace(point.Id) || string.IsNullOrWhiteSpace(point.Name))
            return Results.BadRequest("Id and Name are required.");
        if (!svc.Create(point)) return Results.Conflict($"A point with id '{point.Id}' already exists.");
        noise.Refresh(DateTime.UtcNow);
        return Results.Created($"/api/points/{point.Id}", point);
    }

    private static IResult UpdatePoint(string id, VirtualNoisePoint point, PointsDataService svc, LiveNoiseService noise)
    {
        var toUpdate = point with { Id = id };
        if (!svc.Update(toUpdate)) return Results.NotFound();
        noise.Refresh(DateTime.UtcNow);
        return Results.Ok(toUpdate);
    }

    private static IResult DeletePoint(string id, PointsDataService svc, LiveNoiseService noise)
    {
        if (!svc.Delete(id)) return Results.NotFound();
        noise.Refresh(DateTime.UtcNow);
        return Results.NoContent();
    }
}

using Noise2Quite.Api.Services.Identity;
using System.Security.Claims;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
namespace Noise2Quite.Api.Endpoints;
public static class PointsEndpoints
{
    public static IEndpointRouteBuilder MapPointsEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/points").WithTags("Points");
        group.MapGet("/", GetAllPoints)
             .WithName("GetPoints").AllowAnonymous()
             .WithSummary("GeoJSON FeatureCollection of all virtual noise measurement points.");
        group.MapGet("/{id}", GetPointById)
             .WithName("GetPointById").AllowAnonymous()
             .WithSummary("Single point as a GeoJSON Feature.")
             .Produces<GeoJsonFeature<PointProperties>>(200).Produces(404);
        group.MapGet("/{id}/noise", GetPointNoise)
             .WithName("GetPointNoise").AllowAnonymous()
             .WithSummary("Latest energetic noise level (Lp dB) at a virtual noise point.")
             .Produces<PointNoiseResponse>(200).Produces(204).Produces(404);
        group.MapGet("/{id}/history", GetPointHistory)
             .WithName("GetPointNoiseHistory").RequireRateLimiting(RateLimits.Expensive).AllowAnonymous()
             .WithSummary("Noise of the last 24 hours at this point: ?from=&to= (UTC), ?resolution= step in seconds (10 to 3600, default 60).")
             .Produces<PointNoiseHistoryResponse>(200).Produces(400).Produces(404);
        group.MapGet("/{id}/indicators", GetPointIndicators)
             .WithName("GetPointNoiseIndicators").RequireRateLimiting(RateLimits.Expensive).AllowAnonymous()
             .WithSummary("Lden, levels by day, evening and night over the last year, and aircraft heard in the last 24 hours.")
             .Produces<NoiseIndicators>(200).Produces(404);
        group.MapGet("/noise", GetAllPointsNoise)
             .WithName("GetAllPointsNoise").AllowAnonymous()
             .WithSummary("Latest noise level for every virtual noise point (dashboard overview).")
             .Produces<IReadOnlyList<PointNoiseResponse>>(200);

        // GET /api/points/noise/live
        // Same frame as the map; the map itself reads GET /api/live.
        group.MapGet("/noise/live", GetAllPointsNoiseLive)
             .WithName("GetAllPointsNoiseLive").AllowAnonymous()
             .WithSummary("Noise at every point at the time shown on the map.")
             .Produces<IReadOnlyList<PointNoiseLiveItem>>(200);
        // POST /api/points/noise/debug
        // Returns a full step-by-step acoustic trace for one aircraft + one VNP.
        group.MapPost("/noise/debug", ComputeDebugTrace)
             .WithName("ComputeNoiseDebugTrace").RequireRateLimiting(RateLimits.Expensive).RequireAuthorization(Policies.DebugMode)
             .WithSummary("Step-by-step noise calculation trace for one aircraft → one VNP pair.")
             .Produces<NoiseDebugResult>(200)
             .Produces(400).Produces(404);

        // ── VNP CRUD admin endpoints ───────────────────────────────────────
        // GET  /api/points/admin         – public points and those of the caller, including disabled
        // POST /api/points/admin         – create new point
        // PUT  /api/points/admin/{id}    – update existing point
        // DELETE /api/points/admin/{id}  – delete point
        var admin = app.MapGroup("/api/points/admin").WithTags("Points Admin");

        admin.MapGet("/", GetAllRaw)
             .WithName("GetAllPointsAdmin")
             .RequireAuthorization(Policies.ViewVnp)
             .WithSummary("The public points and those of the caller, disabled ones included (list of the Sensors panel).")
             .Produces<PointList>(200);

        admin.MapPost("/", CreatePoint)
             .WithName("CreatePoint")
             .RequireAuthorization("CreateVnp").RequireRateLimiting(RateLimits.Expensive)
             .WithSummary("Add a point: private to the caller, up to the limit, or public (Feature.ManagePublicVnp). Without Feature.KeepVnp it ends with the session.")
             .Produces<VirtualNoisePoint>(201).Produces(409);

        admin.MapPut("/{id}", UpdatePoint)
             .WithName("UpdatePoint")
             .RequireAuthorization("EditVnp").RequireRateLimiting(RateLimits.Expensive)
             .WithSummary("Change a point of the caller, or a public one (Feature.ManagePublicVnp).")
             .Produces<VirtualNoisePoint>(200).Produces(404);

        admin.MapDelete("/{id}", DeletePoint)
             .WithName("DeletePoint")
             .RequireAuthorization("DeleteVnp").RequireRateLimiting(RateLimits.Expensive)
             .WithSummary("Delete a point of the caller, or a public one (Feature.ManagePublicVnp).")
             .Produces(204).Produces(404);

        return app;
    }
    private static IResult GetAllPoints(PointsDataService svc, ClaimsPrincipal user)
        => Results.Ok(svc.GetFeatureCollection(user.Id()));
    private static IResult GetPointById(string id, PointsDataService svc, ClaimsPrincipal user)
    {
        var f = svc.GetById(id, user.Id());
        return f is not null ? Results.Ok(f) : Results.NotFound();
    }
    private static IResult GetPointNoise(
        string id, PointsDataService points, NoiseHistoryService history, LiveNoiseService noise, ClaimsPrincipal user)
    {
        var f = points.GetById(id, user.Id());
        if (f is null) return Results.NotFound();
        var response = ToResponse(f.Properties, history, noise.FrameShownAt(DateTime.UtcNow));
        return response.Latest is not null ? Results.Ok(response) : Results.NoContent();
    }

    private static IResult GetPointHistory(
        string id, PointsDataService points, NoiseHistoryService history, ClaimsPrincipal user,
        DateTimeOffset? from = null, DateTimeOffset? to = null, int resolution = 60)
    {
        var f = points.GetById(id, user.Id());
        if (f is null) return Results.NotFound();

        if (to?.Year < 2000 || from?.Year < 2000) return Results.BadRequest("'from' and 'to' are dates of this century.");
        var toUtc   = to?.UtcDateTime   ?? DateTime.UtcNow;
        var fromUtc = from?.UtcDateTime ?? toUtc.AddHours(-24);
        if (fromUtc >= toUtc) return Results.BadRequest("'from' must be before 'to'.");

        var step = Math.Clamp(resolution, NoiseHistoryService.SlotSeconds, 3600);
        step -= step % NoiseHistoryService.SlotSeconds;
        var (steps, statistics) = history.GetHistory(id, fromUtc, toUtc, step);
        return Results.Ok(new PointNoiseHistoryResponse(
            id, f.Properties.Name, f.Properties.InfluenceRadiusKm, step, steps, statistics));
    }

    private static async Task<IResult> GetPointIndicators(
        string id, NoiseIndicatorService indicators, ClaimsPrincipal user, CancellationToken ct)
        => await indicators.GetAsync(id, ct, user.Id()) is { } found ? Results.Ok(found) : Results.NotFound();

    private static IResult GetAllPointsNoise(
        PointsDataService points, NoiseHistoryService history, LiveNoiseService noise, ClaimsPrincipal user)
    {
        var frame = noise.FrameShownAt(DateTime.UtcNow);
        return Results.Ok(points.GetFeatureCollection(user.Id()).Features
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

    private static IResult GetAllPointsNoiseLive(LiveNoiseService noise, PointsDataService points, ClaimsPrincipal user)
    {
        var frame = noise.FrameShownAt(DateTime.UtcNow);
        if (frame is null || frame.Items.Count == 0)
            return Results.NoContent();
        var seen = points.VisibleTo(user.Id()).Select(p => p.Id).ToHashSet();
        return Results.Ok(frame.Items.Where(i => seen.Contains(i.PointId)));
    }

    /// <summary>POST /api/points/noise/debug — full step-by-step trace for one aircraft + one VNP.</summary>
    private static async Task<IResult> ComputeDebugTrace(
        NoiseDebugRequest           req,
        VirtualNoiseComputerService computerSvc,
        PointsDataService           points,
        ClaimsPrincipal             user,
        CancellationToken           ct)
    {
        if (req?.Aircraft is null || string.IsNullOrWhiteSpace(req.PointId))
            return Results.BadRequest("Aircraft and PointId are required.");
        if (points.Find(req.PointId, user.Id()) is null) return Results.NotFound($"Point '{req.PointId}' not found.");

        var result = await computerSvc.ComputeDebugAsync(req.Aircraft, req.PointId, ct)
            .ConfigureAwait(false);
        return result is not null ? Results.Ok(result) : Results.NotFound($"Point '{req.PointId}' not found, or altitude of the aircraft unknown.");
    }

    // ── VNP CRUD handlers ─────────────────────────────────────────────────────

    private static IResult GetAllRaw(PointsDataService svc, ClaimsPrincipal user)
        => Results.Ok(new PointList(svc.VisibleTo(user.Id()).OrderBy(p => p.IsPublic).ToList(), svc.PrivateCount(user.Id()!), svc.MaxPerUser));

    private static async Task<IResult> CreatePoint(
        PointRequest asked, PointsDataService svc, GroundElevationService ground, LiveSnapshotService live, PermissionService permissions, ClaimsPrincipal user,
        CancellationToken ct)
    {
        if (Error(asked) is { } error) return Results.BadRequest(error);
        if (asked.IsPublic && !ManagesPublic(user)) return Results.Forbid();
        if (asked.IsPublic && !ValidId(asked.Id)) return Results.BadRequest("The id of a public point has 1 to 32 letters, digits, - or _.");

        var (result, point) = svc.Create(Point(asked, asked.Id?.Trim() ?? "", asked.IsPublic ? null : user.Id()!) with { GroundM = await ground.AtAsync(asked.Lat, asked.Lon, ct) },
            temporary: !asked.IsPublic && !await KeepsAsync(permissions, user));
        if (result == PointChange.LimitReached)
            return Results.Conflict($"You already have {svc.PrivateCount(user.Id()!)} private points; the limit is {svc.MaxPerUser}. Delete one first.");
        if (point is null) return Results.Conflict($"A point with id '{asked.Id}' already exists.");
        live.Refresh();
        return Results.Created($"/api/points/{point.Id}", point);
    }

    private static async Task<IResult> UpdatePoint(
        string id, PointRequest asked, PointsDataService svc, GroundElevationService ground, LiveSnapshotService live, PermissionService permissions,
        ClaimsPrincipal user, CancellationToken ct)
    {
        if (svc.Find(id, user.Id()) is not { } current) return Results.NotFound();
        if ((current.IsPublic || asked.IsPublic) && !ManagesPublic(user)) return Results.Forbid();
        if (Error(asked) is { } error) return Results.BadRequest(error);
        if (current.IsPublic && !asked.IsPublic) return Results.BadRequest("A public point cannot become private: other people may use it.");

        var point = Point(asked, current.Id, asked.IsPublic ? null : current.OwnerId) with
        {
            Settings = asked.Settings ?? current.Settings,
            GroundM = (asked.Lat, asked.Lon) == (current.Lat, current.Lon) && current.GroundM is { } known ? known : await ground.AtAsync(asked.Lat, asked.Lon, ct),
        };
        // Somebody who has received the permission since keeps the point by saving it.
        if (!point.IsPublic && !await KeepsAsync(permissions, user)) point = point with { ExpiresUtc = current.ExpiresUtc };
        if (svc.Update(point) == PointChange.NotFound) return Results.NotFound();
        live.Refresh();
        return Results.Ok(point);
    }

    private static IResult DeletePoint(string id, PointsDataService svc, LiveSnapshotService live, ClaimsPrincipal user)
    {
        if (svc.Find(id, user.Id()) is not { } current) return Results.NotFound();
        if (current.IsPublic && !ManagesPublic(user)) return Results.Forbid();
        if (svc.Delete(current.Id) == PointChange.NotFound) return Results.NotFound();
        live.Refresh();
        return Results.NoContent();
    }

    /// <summary>From the database: a token given before the permission existed would make a point disappear.</summary>
    private static Task<bool> KeepsAsync(PermissionService permissions, ClaimsPrincipal user)
        => permissions.HasPermissionAsync(user.Id()!, PermissionCodes.KeepVnp);

    private static bool ManagesPublic(ClaimsPrincipal user) => user.HasClaim("permission", PermissionCodes.ManagePublicVnp);

    private static VirtualNoisePoint Point(PointRequest p, string id, string? owner)
        => new(id, p.Name!.Trim(), p.Lat, p.Lon, p.Enabled, p.InfluenceRadiusKm, p.ConeHalfAngleDeg) { OwnerId = owner, Settings = p.Settings ?? StationSettings.Default };

    public static bool ValidId(string? id)
        => id?.Trim() is { Length: > 0 and <= 32 } text && text.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_');

    /// <summary>Why a point is refused, null when it is fine.</summary>
    private static string? Error(PointRequest p)
        => p.Name?.Trim() is not { Length: > 0 and <= 100 } ? "Give a name of 100 characters at most."
         : p.Lat is not (>= -90 and <= 90) || p.Lon is not (>= -180 and <= 180) ? "The coordinates are not on the Earth."
         : ConeError(p.ConeHalfAngleDeg, p.InfluenceRadiusKm) ?? p.Settings?.Error();

    /// <summary>Why a listening cone is refused, null when it is fine. 0 asks for the default.</summary>
    public static string? ConeError(double halfAngleDeg, double lengthKm)
        => halfAngleDeg != 0 && halfAngleDeg is not (>= ListeningCone.NarrowestHalfAngle_deg and <= ListeningCone.WidestHalfAngle_deg)
            ? $"The cone half-angle must be between {ListeningCone.NarrowestHalfAngle_deg} and {ListeningCone.WidestHalfAngle_deg} degrees."
         : lengthKm is not (>= 0 and <= ListeningCone.Longest_km)
            ? $"The cone length must be between 0 and {ListeningCone.Longest_km} km."
         : null;
}

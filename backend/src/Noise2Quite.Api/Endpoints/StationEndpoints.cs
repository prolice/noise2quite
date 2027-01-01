using System.Security.Claims;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Endpoints;

/// <summary>Settings of the stations: tried on a past day, then applied. The private ones too, for who manages the public ones.</summary>
public static class StationEndpoints
{
    /// <summary>One at a time: a day takes a second or two of the whole processor, and the server is small.</summary>
    private static readonly SemaphoreSlim Trials = new(1);

    public static void MapStationEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/admin/stations").WithTags("Admin").RequireAuthorization(Policies.AdminPanel)
            .AddEndpointFilter(async (context, next) =>
                await context.HttpContext.RequestServices.GetRequiredService<AdminGuard>().TokenIsCurrentAsync() ? await next(context) : Results.Unauthorized());

        group.MapGet("", (PointsDataService points) => Results.Ok(points.VisibleTo(null).Select(p =>
            {
                var cone = points.ConeOf(p);
                return p with { ConeHalfAngleDeg = cone.HalfAngle_deg, InfluenceRadiusKm = cone.Length_km };
            })))
            .WithName("AdminStations").WithSummary("The public stations with the settings in use.");

        group.MapPut("", (StationsChange change, PointsDataService points, LiveSnapshotService live, AdminGuard guard) =>
            {
                if (Error(change.ConeHalfAngleDeg, change.InfluenceRadiusKm, change.Settings) is { } error) return Results.Problem(error, statusCode: 400);
                var asked = change.PointIds?.Distinct().ToList() ?? [];
                var found = points.GetAllRaw().Where(p => asked.Contains(p.Id)).ToList();
                if (asked.Count == 0 || found.Count != asked.Count) return Results.Problem("Give stations that exist.", statusCode: 400);
                points.Update(found.Select(p => p with
                    { ConeHalfAngleDeg = change.ConeHalfAngleDeg, InfluenceRadiusKm = change.InfluenceRadiusKm,
                      Settings = p.Id == change.ZoneOf ? change.Settings! : change.Settings! with { Zone = p.Settings.Zone } }).ToList());
                guard.Done("SetStations", string.Join(' ', asked), $"cone {change.ConeHalfAngleDeg} deg, {change.InfluenceRadiusKm} km, {change.Settings}");
                live.Refresh();
                return Results.NoContent();
            })
            .WithName("AdminSetStations").RequireAuthorization(Policies.ManagePublicVnp).RequireRateLimiting(RateLimits.Expensive)
            .WithSummary("Give the same settings to several stations, public or private. The past days of the public ones are then to be computed again.");

        group.MapGet("private", (PointsDataService points) => Results.Ok(points.Private()))
            .WithName("AdminPrivateStations").RequireAuthorization(Policies.ManagePublicVnp)
            .WithSummary("The private stations of everybody at this airport, with their owner.");

        group.MapPost("private/{id}/publish", (string id, StationPublication asked, PointsDataService points, LiveSnapshotService live, AdminGuard guard) =>
            {
                var (newId, name) = (asked.Id?.Trim() is { Length: > 0 } given ? given : id, asked.Name?.Trim());
                if (!PointsEndpoints.ValidId(newId)) return Results.Problem("The id of a public station has 1 to 32 letters, digits, - or _.", statusCode: 400);
                if (name is not { Length: > 0 and <= 100 }) return Results.Problem("Give a name of 100 characters at most.", statusCode: 400);
                switch (points.Publish(id, newId, name))
                {
                    case PointChange.NotFound: return Results.NotFound();
                    case PointChange.Exists:   return Results.Problem($"There is already a station {newId}.", statusCode: 409);
                }
                guard.Done("PublishStation", newId, $"was the private station {id}");
                live.Refresh();
                return Results.NoContent();
            })
            .WithName("AdminPublishStation").RequireAuthorization(Policies.ManagePublicVnp).RequireRateLimiting(RateLimits.Expensive)
            .WithSummary("Make a private station public, for good: its owner no longer has it.");

        group.MapPost("trial", async (
                StationTrialAsk ask, PointsDataService points, PastNoiseService noise, TrackHistoryService history, Airports airports,
                IOptions<TrackHistoryOptions> options, ClaimsPrincipal user, CancellationToken ct) =>
            {
                if (!options.Value.Enabled) return Results.Problem("The history is not configured on this server.", statusCode: 503);
                if (Error(ask.ConeHalfAngleDeg, ask.InfluenceRadiusKm, ask.Settings) is { } error) return Results.Problem(error, statusCode: 400);
                if (ask.PointId is null || points.GetAllRaw().FirstOrDefault(p => p.Id == ask.PointId) is not { } point
                    || !point.IsPublic && !user.HasClaim("permission", PermissionCodes.ManagePublicVnp)) return Results.NotFound();
                var airport = airports.Current;
                var today   = TrackHistoryService.DateAt(airport, history.Now);
                if (ask.Date >= today || ask.Date < KeptDays.First(today)) return Results.Problem("Ask for a day that is over and still kept.", statusCode: 400);

                await Trials.WaitAsync(ct);
                try
                {
                    var (from, to) = TrackHistoryService.PeriodOf(airport, ask.Date);
                    // Nothing is saved for a private station, which may also be disabled.
                    var now   = await (point.IsPublic ? noise.StationAsync(airport, point, from, to, ct) : noise.TrialAsync(airport, point, from, to, ct));
                    var tried = await noise.TrialAsync(airport, point with
                        { ConeHalfAngleDeg = ask.ConeHalfAngleDeg, InfluenceRadiusKm = ask.InfluenceRadiusKm, Settings = ask.Settings! }, from, to, ct);
                    return Results.Ok(new StationTrial(point.Id, ask.Date, now.Levels, tried.Levels));
                }
                finally { Trials.Release(); }
            })
            .WithName("AdminTryStation").RequireRateLimiting(RateLimits.Expensive)
            .WithSummary("Noise of a past day at one station with other settings, beside the present one. Nothing is saved.");
    }

    private static string? Error(double halfAngleDeg, double lengthKm, StationSettings? settings)
        => PointsEndpoints.ConeError(halfAngleDeg, lengthKm) ?? (settings is null ? "Give the settings." : settings.Error());
}

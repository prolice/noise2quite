using System.Security.Claims;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Endpoints;

public static class LiveEndpoints
{
    public static IEndpointRouteBuilder MapLiveEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/live", GetLive)
           .WithTags("Live")
           .WithName("GetLive").AllowAnonymous()
           .WithSummary("Everything the map shows until the next poll: tracks and noise, second by second. " +
                        "?since= version already received; 204 when there is nothing newer.")
           .Produces<LiveView>(200).Produces(204);
        return app;
    }

    private static IResult GetLive(LiveSnapshotService live, PointsDataService points, Airports airports, ClaimsPrincipal user, long since = 0)
        // Live traffic is followed around one airport only.
        => airports.Current.Icao == airports.Default.Icao && live.Current is { } view && view.Version != since
            ? Results.Ok(view with { ServerNowUtc = DateTimeOffset.UtcNow, Noise = Seen(view.Noise, points.VisibleTo(user.Id())) })
            : Results.NoContent();

    /// <summary>The noise is computed once for everybody, private points included.</summary>
    public static NoiseTimeline? Seen(NoiseTimeline? noise, IReadOnlyList<VirtualNoisePoint> visible)
    {
        var ids = visible.Select(p => p.Id).ToHashSet();
        return noise is null ? null : noise with { Points = noise.Points.Where(p => ids.Contains(p.PointId)).ToList() };
    }
}

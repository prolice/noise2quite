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

    private static IResult GetLive(LiveSnapshotService live, long since = 0)
        => live.Current is { } view && view.Version != since
            ? Results.Ok(view with { ServerNowUtc = DateTimeOffset.UtcNow })
            : Results.NoContent();
}

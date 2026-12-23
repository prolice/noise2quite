using System.Security.Claims;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Services;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Endpoints;

/// <summary>The past days near the airport. How far back depends on the account, and is checked here.</summary>
public static class HistoryEndpoints
{
    private const int MaxHours = 48;

    public static void MapHistoryEndpoints(this WebApplication app)
    {
        var grp = app.MapGroup("/api/history").WithTags("History").RequireRateLimiting(RateLimits.Expensive)
            .AddEndpointFilter(async (context, next) =>
                context.HttpContext.RequestServices.GetRequiredService<IOptions<TrackHistoryOptions>>().Value.Enabled
                    ? await next(context)
                    : Results.Problem("The history is not configured on this server.", statusCode: 503));

        grp.MapGet("days", async (
            TrackHistoryService history, AirportSwitchService airports, IOptions<TrackHistoryOptions> options,
            ClaimsPrincipal user, CancellationToken ct) =>
        {
            var airport = airports.Current;
            return Results.Ok(new
            {
                Airport = airport.Icao, airport.Timezone, DaysBack = history.DaysBack(SignedIn(user)), options.Value.MemberDays, MaxHours,
                Days    = await history.DaysAsync(airport, SignedIn(user), ct),
            });
        })
        .WithName("GetHistoryDays").AllowAnonymous()
        .WithSummary("The days this person can see: number of passages and hours without data.");

        grp.MapGet("tracks", async (
            long from, long to,
            TrackHistoryService history, AirportSwitchService airports, TrafficKindService kinds, AltitudeService altitudes,
            ClaimsPrincipal user, CancellationToken ct) =>
        {
            if (from < 0 || to <= from || to - from > MaxHours * 3600L)
                return Results.Problem($"Ask for a period of {MaxHours} hours at most, in Unix seconds.", statusCode: 400);

            var airport = airports.Current;
            if (from < history.EarliestUtc(airport, SignedIn(user)))
                return TooOld(history, user);

            var period = await history.ReadAsync(airport, from, Math.Min(to, DateTimeOffset.UtcNow.ToUnixTimeSeconds()), ct);
            var pictures = period.Tracks.Select(t => t.Icao24).Distinct().ToDictionary(id => id, id => kinds.Of(id, onGround: false));
            return Results.Ok(new
            {
                Airport = airport.Icao, FromUtc = from, ToUtc = to, period.Gaps, period.Weather,
                PointFields = new[] { "seconds after startUtc", "lat", "lon", "pressureFt", "satelliteFt", "speedKt", "trackDeg", "verticalRateFtMin", "seaLevelM" },
                Tracks = period.Tracks.Select(t => new
                {
                    Id = $"{t.StartUtc}_{t.Icao24}", t.Icao24, t.Callsign, t.AircraftType, t.Registration, Traffic = pictures[t.Icao24], t.Kind, t.StartUtc, t.EndUtc, t.MinHeightM,
                    Points = TrackPoints.Read(t.Points, t.StartUtc).Zip(altitudes.OfPast(t, period.Weather), (p, seaLevel) => new double?[]
                        { Math.Round(p.Utc - t.StartUtc, 1), p.Lat, p.Lon, p.PressureFt, p.SatelliteFt, p.SpeedKt, p.TrackDeg, p.VerticalRateFtMin, seaLevel is { } m ? Math.Round(m) : null }),
                }),
            });
        })
        .WithName("GetHistoryTracks").AllowAnonymous()
        .WithSummary("Every passage of a period with all its points. seaLevelM is corrected like the live traffic, the other altitudes are as received.");

        grp.MapGet("route", async (
            string icao24, long start,
            TrackHistoryService history, AirportSwitchService airports, FlightRouteService routes, ClaimsPrincipal user, CancellationToken ct) =>
        {
            // A flight shown to this person can have started a little before their first day.
            var earliest = history.EarliestUtc(airports.Current, SignedIn(user));
            if (start < earliest - 6 * 3600) return TooOld(history, user);
            if (start > DateTimeOffset.UtcNow.ToUnixTimeSeconds()) return Results.NotFound();

            var flight = (await history.ReadAsync(airports.Current, start, start + 1, ct)).Tracks
                .FirstOrDefault(t => t.StartUtc == start && t.Icao24.Equals(icao24, StringComparison.OrdinalIgnoreCase));
            if (flight is null) return Results.NotFound();
            if (flight.EndUtc <= earliest) return TooOld(history, user);
            return routes.OfPast(flight) is { } route ? Results.Ok(route) : Results.NoContent();
        })
        .WithName("GetHistoryRoute").AllowAnonymous()
        .WithSummary("Origin and destination of a past flight: usual route of its callsign, when its track agrees. 204 when unknown.");
    }

    private static IResult TooOld(TrackHistoryService history, ClaimsPrincipal user) => SignedIn(user)
        ? Results.Problem($"The history goes back {history.DaysBack(true)} days.", statusCode: 403)
        : Results.Problem("Sign in to go further back.", statusCode: 401);

    private static bool SignedIn(ClaimsPrincipal user) => user.Identity?.IsAuthenticated == true;
}

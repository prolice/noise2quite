using System.Security.Claims;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Corridors;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Endpoints;

/// <summary>
/// How the archived departures and arrivals followed the published routes. Only for the accounts that
/// <see cref="RouteProofService"/> lets in: they proved that they hold the official charts, so the corridors of the
/// departure routes and approaches are drawn for them too. Named points and arrival routes stay with <c>Feature.ViewAirportProcedures</c>.
/// </summary>
public static class RouteCheckEndpoints
{
    private const int MaxHours = 48;

    public static void MapRouteCheckEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/history/route-check").WithTags("History").RequireAuthorization("AuthenticatedUser").RequireRateLimiting(RateLimits.Expensive)
            .AddEndpointFilter(async (context, next) =>
            {
                var services = context.HttpContext.RequestServices;
                var airport  = services.GetRequiredService<Airports>().Current;
                if (!await services.GetRequiredService<RouteProofService>().GrantedAsync(context.HttpContext.User.Id()!, airport.Icao, context.HttpContext.RequestAborted))
                    return Results.Forbid();
                return services.GetRequiredService<IOptions<TrackHistoryOptions>>().Value.Enabled
                    ? await next(context) : Results.Problem("The history is not configured on this server.", statusCode: 503);
            });

        group.MapGet("", async (long from, long to, bool? paths, bool? fresh, RouteCheckService checks, RouteCheckArchive archive, TrackHistoryService history, Airports airports, HttpContext http, CancellationToken ct) =>
        {
            if (from < 0 || to <= from || to - from > MaxHours * 3600L)
                return Results.Problem($"Ask for a period of {MaxHours} hours at most, in Unix seconds.", statusCode: 400);
            var airport = airports.Current;
            if (from < await history.EarliestUtcAsync(airport, signedIn: true, ct)) return Results.Problem("This period is older than what your account can see.", statusCode: 403);
            if (await checks.RoutesAsync(airport, ct) is not { } routes) return Results.Problem("No route is loaded for this airport.", statusCode: 404);

            http.Response.Headers.CacheControl = "private, no-store";
            // Whole past days are read as the daily check judged them. Their lines along the route are not kept: those are computed.
            if (paths != true && fresh != true && await archive.PeriodAsync(from, to, ct) is { } kept)
                return Results.Ok(new
                {
                    Airport = airport.Icao, airport.Timezone, FromUtc = from, ToUtc = to, Settings = JsonSerializer.Deserialize<JsonElement>(kept[0].Day.Settings),
                    Overflights = kept.Sum(d => d.Day.Overflights), Local = kept.Sum(d => d.Day.Local), Light = kept.All(d => d.Day.Light is not null) ? kept.Sum(d => d.Day.Light) : null, kept[^1].Day.DepartureRoutes, kept[^1].Day.ApproachRoutes,
                    LandReturnFt = checks.LandReturnRule(airport)?.MinFt,
                    Flights = kept.SelectMany(d => d.Flights).DistinctBy(f => f.GetProperty("id").GetString()),
                    Stored = new { ComputedAtUtc = kept.Min(d => d.Day.ComputedAtUtc), Current = kept.All(d => d.Day.Fingerprint == archive.Fingerprint(routes)) },
                });
            var period = await checks.PeriodAsync(airport, routes, from, Math.Min(to, DateTimeOffset.UtcNow.ToUnixTimeSeconds()), positions: paths == true, ct);
            return Results.Ok(new
            {
                Airport = airport.Icao, airport.Timezone, FromUtc = from, ToUtc = to, Settings = (object)checks.Settings,
                period.Overflights, period.Local, Light = (int?)period.Light, period.DepartureRoutes, period.ApproachRoutes,
                LandReturnFt = checks.LandReturnRule(airport)?.MinFt,
                Flights = period.Flights.Select(f => RouteCheckJson.Flight(f, positions: false, paths: paths == true)),
                Stored = (object?)null,
            });
        })
        .WithName("GetRouteChecks")
        .WithSummary("Every departure and arrival of a period against the published routes: route taken as the nearest, verdict, and each stay outside its corridor. A period made of whole past days is read as the daily check judged it (stored: when, and whether today's rules are the same); fresh=true computes it again. With paths=true, each flight also has its line along the route: distance, offset to the side, limit.");

        group.MapGet("corridors", async (RouteCheckService checks, Airports airports, HttpContext http, CancellationToken ct) =>
        {
            var airport = airports.Current;
            if (await checks.RoutesAsync(airport, ct) is not { } routes) return Results.Problem("No route is loaded for this airport.", statusCode: 404);
            double[] Place((double Lat, double Lon) p) => [Math.Round(p.Lat, 5), Math.Round(p.Lon, 5)];
            http.Response.Headers.CacheControl = "private, no-store";
            return Results.Ok(new
            {
                Airport = airport.Icao, Settings = checks.Settings,
                Corridors = routes.Select(r => RouteConformance.Shape(r, (airport.Lat, airport.Lon), checks.Settings))
                    .Select(c => new { c.Id, c.Kind, c.Runway, c.LengthNm, Axis = c.Axis.Select(Place), Ring = c.Ring.Select(Place), c.LowFt, c.HighFt }),
            });
        })
        .WithName("GetRouteCorridors")
        .WithSummary("The corridor of each departure route and approach as it is judged: axis and outline. An account that handed in the charts has them already.");

        group.MapGet("flight", async (string icao24, long start, bool? positions, RouteCheckService checks, RouteCheckArchive archive, TrackHistoryService history, Airports airports, HttpContext http, CancellationToken ct) =>
        {
            var airport = airports.Current;
            if (start < await history.EarliestUtcAsync(airport, signedIn: true, ct) - 6 * 3600) return Results.Problem("This flight is older than what your account can see.", statusCode: 403);
            if (await checks.RoutesAsync(airport, ct) is not { } routes) return Results.Problem("No route is loaded for this airport.", statusCode: 404);
            http.Response.Headers.CacheControl = "private, no-store";
            if (positions == false && await archive.FlightAsync(icao24, start, ct) is { } kept) return Results.Ok(kept);
            var period = await history.ReadAsync(airport, start, start + 3 * 3600, ct);
            var track  = period.Tracks.FirstOrDefault(t => t.StartUtc == start && t.Icao24.Equals(icao24, StringComparison.OrdinalIgnoreCase));
            if (track is null || track.Kind is not (TrackKind.Departure or TrackKind.Arrival) || checks.IsLight(track)) return Results.NotFound();
            return Results.Ok(RouteCheckJson.Flight(checks.Check(airport, routes, track, period.Weather, positions: positions != false), positions: positions != false, paths: false));
        })
        .WithName("GetRouteCheckOfFlight")
        .WithSummary("One flight against its route, position by position: distance along the route, offset to the side, limit there, and height against the floor or the slope.");
    }
}

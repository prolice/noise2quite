using System.Security.Claims;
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
                var airport  = services.GetRequiredService<AirportSwitchService>().Current;
                if (!await services.GetRequiredService<RouteProofService>().GrantedAsync(context.HttpContext.User.Id()!, airport.Icao, context.HttpContext.RequestAborted))
                    return Results.Forbid();
                return services.GetRequiredService<IOptions<TrackHistoryOptions>>().Value.Enabled
                    ? await next(context) : Results.Problem("The history is not configured on this server.", statusCode: 503);
            });

        group.MapGet("", async (long from, long to, bool? paths, RouteCheckService checks, TrackHistoryService history, AirportSwitchService airports, HttpContext http, CancellationToken ct) =>
        {
            if (from < 0 || to <= from || to - from > MaxHours * 3600L)
                return Results.Problem($"Ask for a period of {MaxHours} hours at most, in Unix seconds.", statusCode: 400);
            var airport = airports.Current;
            if (from < await history.EarliestUtcAsync(airport, signedIn: true, ct)) return Results.Problem("This period is older than what your account can see.", statusCode: 403);
            if (await checks.RoutesAsync(airport, ct) is not { } routes) return Results.Problem("No route is loaded for this airport.", statusCode: 404);

            var period = await checks.PeriodAsync(airport, routes, from, Math.Min(to, DateTimeOffset.UtcNow.ToUnixTimeSeconds()), positions: paths == true, ct);
            http.Response.Headers.CacheControl = "private, no-store";
            return Results.Ok(new
            {
                Airport = airport.Icao, airport.Timezone, FromUtc = from, ToUtc = to, Settings = checks.Settings,
                period.Overflights, period.Local, period.DepartureRoutes, period.ApproachRoutes,
                Flights = period.Flights.Select(f => Flight(f, positions: false, paths: paths == true)),
            });
        })
        .WithName("GetRouteChecks")
        .WithSummary("Every departure and arrival of a period against the published routes: route taken as the nearest, verdict, and each stay outside its corridor. With paths=true, each flight also has its line along the route: distance, offset to the side, limit.");

        group.MapGet("corridors", async (RouteCheckService checks, AirportSwitchService airports, HttpContext http, CancellationToken ct) =>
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

        group.MapGet("flight", async (string icao24, long start, bool? positions, RouteCheckService checks, TrackHistoryService history, AirportSwitchService airports, HttpContext http, CancellationToken ct) =>
        {
            var airport = airports.Current;
            if (start < await history.EarliestUtcAsync(airport, signedIn: true, ct) - 6 * 3600) return Results.Problem("This flight is older than what your account can see.", statusCode: 403);
            if (await checks.RoutesAsync(airport, ct) is not { } routes) return Results.Problem("No route is loaded for this airport.", statusCode: 404);
            var period = await history.ReadAsync(airport, start, start + 3 * 3600, ct);
            var track  = period.Tracks.FirstOrDefault(t => t.StartUtc == start && t.Icao24.Equals(icao24, StringComparison.OrdinalIgnoreCase));
            if (track is null || track.Kind is not (TrackKind.Departure or TrackKind.Arrival)) return Results.NotFound();
            http.Response.Headers.CacheControl = "private, no-store";
            return Results.Ok(Flight(checks.Check(airport, routes, track, period.Weather, positions: positions != false), positions: positions != false, paths: false));
        })
        .WithName("GetRouteCheckOfFlight")
        .WithSummary("One flight against its route, position by position: distance along the route, offset to the side, limit there, and height against the floor or the slope.");
    }

    private static object Flight(FlightRouteCheck f, bool positions, bool paths) => new
    {
        Id = $"{f.Track.StartUtc}_{f.Track.Icao24}", f.Track.Icao24, f.Track.Callsign, f.Track.AircraftType, f.Track.Kind, f.Track.StartUtc, f.Track.EndUtc,
        f.Check.Verdict, f.Reason, Route = f.Check.RouteId, f.Check.Runway, f.Check.BenefitOfDoubt,
        Assignment = f.Check.Assignment is { } a ? new
        {
            Route = a.RouteId, a.Runway, OffsetNm = Math.Round(a.OffsetNm, 2), Confidence = Math.Round(a.Confidence, 2), a.Same,
            Next = a.NextId, NextOffsetNm = a.NextOffsetNm is { } n ? Math.Round(n, 2) : (double?)null, TrackNm = Math.Round(a.TrackNm, 1), a.Positions,
        } : null,
        f.SampleCount, FirstHeightFt = Round(f.FirstHeightFt), LastHeightFt = Round(f.LastHeightFt),
        Judged = f.Check.Verdict == RouteVerdict.NoRoute ? 0 : f.Check.Candidates.FirstOrDefault(c => c.Id == f.Check.RouteId)?.Positions ?? 0,
        MeanOffsetNm = f.Check.Candidates.FirstOrDefault(c => c.Id == f.Check.RouteId) is { } own ? Math.Round(own.MeanOffsetNm, 3) : (double?)null,
        GapShare = Math.Round(f.Check.GapShare, 3),
        Candidates = f.Check.Candidates.Select(c => new
        {
            c.Id, c.Runway, MeanOffsetNm = Math.Round(c.MeanOffsetNm, 3), c.Positions,
            TrackOffsetNm = Math.Round(c.TrackOffsetNm, 3), c.TrackPositions, TrackNm = Math.Round(c.TrackNm, 1),
        }),
        Excursions = f.Check.Excursions.Select(e => new
        {
            e.Vertical, e.Kept, FromUtc = Math.Round(e.FromUtc, 1), ToUtc = Math.Round(e.ToUtc, 1), Seconds = Math.Round(e.Seconds, 1),
            FromNm = Math.Round(e.FromNm, 2), ToNm = Math.Round(e.ToNm, 2), Max = Math.Round(e.Max, e.Vertical ? 0 : 2), Over = Math.Round(e.Over, e.Vertical ? 0 : 2),
            e.Side, HeightFt = Math.Round(e.HeightFt), e.Lat, e.Lon,
        }),
        Gaps = f.Check.Gaps.Select(g => new { FromUtc = Math.Round(g.FromUtc, 1), ToUtc = Math.Round(g.ToUtc, 1), FromNm = Math.Round(g.FromNm, 2), ToNm = Math.Round(g.ToNm, 2) }),
        // Along the route, to the side, limit there, outside: the line of the flight in its corridor.
        Path = paths ? f.Check.Positions.Select(p => new[] { Math.Round(p.AlongNm, 2), Math.Round(p.OffsetNm, 2), Math.Round(p.LimitNm, 2), p.Outside ? 1 : 0 }) : null,
        PositionFields = positions ? new[] { "utc", "lat", "lon", "heightFt", "alongNm", "offsetNm", "limitNm", "verticalFt", "verticalLimitFt", "outside" } : null,
        Positions = positions ? f.Check.Positions.Select(p => new double?[]
            { Math.Round(p.Utc, 1), p.Lat, p.Lon, Math.Round(p.HeightFt), Math.Round(p.AlongNm, 3), Math.Round(p.OffsetNm, 3), Math.Round(p.LimitNm, 3),
              p.VerticalFt is { } v ? Math.Round(v) : null, p.VerticalLimitFt is { } l ? Math.Round(l) : null, p.Outside ? 1 : 0 }) : null,
        // Everything recorded in the air, to draw the flight: time, place, height above the runway.
        Track = positions ? f.Samples.Select(p => new[] { Math.Round(p.Utc, 1), Math.Round(p.Lat, 5), Math.Round(p.Lon, 5), Math.Round(p.HeightFt) }) : null,
    };

    private static double? Round(double? value) => value is { } v ? Math.Round(v) : null;
}

using System.Security.Claims;
using Microsoft.Extensions.Options;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Common;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Endpoints;

/// <summary>The past days near the airport. How far back depends on the account, and is checked here.</summary>
public static class HistoryEndpoints
{
    private const int MaxHours = 48;
    private const int MaxNoiseMinutes = 10;
    /// <summary>About 45 km: nothing is recorded further.</summary>
    private const double MaxPlaceDeg = 0.4;
    private const string PlaceId = "place";
    public sealed record AddressQuestion(double Lat, double Lon);
    /// <param name="Start">Start of the flight (Unix seconds).</param>
    public sealed record FlightQuestion(double Lat, double Lon, string? Icao24, long Start);

    public static void MapHistoryEndpoints(this WebApplication app)
    {
        var grp = app.MapGroup("/api/history").WithTags("History").RequireRateLimiting(RateLimits.Expensive)
            .AddEndpointFilter(async (context, next) =>
                context.HttpContext.RequestServices.GetRequiredService<IOptions<TrackHistoryOptions>>().Value.Enabled
                    ? await next(context)
                    : Results.Problem("The history is not configured on this server.", statusCode: 503));

        grp.MapGet("days", async (
            TrackHistoryService history, Airports airports,
            ClaimsPrincipal user, CancellationToken ct) =>
        {
            var airport = airports.Current;
            return Results.Ok(new
            {
                Airport = airport.Icao, airport.Timezone, DaysBack = await history.DaysBackAsync(airport, SignedIn(user), ct), MemberDays = history.MemberDays(airport), MaxHours,
                Days    = await history.DaysAsync(airport, SignedIn(user), ct),
            });
        })
        .WithName("GetHistoryDays").AllowAnonymous()
        .WithSummary("The days this person can see: number of passages and hours without data.");

        grp.MapGet("tracks", async (
            long from, long to,
            TrackHistoryService history, Airports airports, TrafficKindService kinds, PastTrafficService traffic,
            ClaimsPrincipal user, CancellationToken ct) =>
        {
            if (from < 0 || to <= from || to - from > MaxHours * 3600L)
                return Results.Problem($"Ask for a period of {MaxHours} hours at most, in Unix seconds.", statusCode: 400);

            var airport = airports.Current;
            if (from < await history.EarliestUtcAsync(airport, SignedIn(user), ct))
                return TooOld(history, airport, user);

            var period = await history.ReadAsync(airport, from, Math.Min(to, DateTimeOffset.UtcNow.ToUnixTimeSeconds()), ct);
            var pictures = period.Tracks.Select(t => t.Icao24).Distinct().ToDictionary(id => id, id => kinds.Of(id, onGround: false));
            return Results.Ok(new
            {
                Airport = airport.Icao, FromUtc = from, ToUtc = to, period.Gaps, Weather = PastWeather.Observe(airport.Icao, period.Weather),
                PointFields = new[] { "seconds after startUtc", "lat", "lon", "pressureFt", "satelliteFt", "speedKt", "trackDeg", "verticalRateFtMin", "seaLevelM" },
                Tracks = period.Tracks.Select(t =>
                {
                    var flight = traffic.Of(t, period.Weather);
                    return new
                    {
                        Id = $"{t.StartUtc}_{t.Icao24}", t.Icao24, t.Callsign, t.AircraftType, t.Registration, Traffic = pictures[t.Icao24], t.Kind, t.StartUtc, t.EndUtc, t.MinHeightM, t.Rebuilt,
                        Points = TrackPoints.Read(t.Points, t.StartUtc).Select((p, i) => new double?[]
                            { Math.Round(p.Utc - t.StartUtc, 1), p.Lat, p.Lon, p.PressureFt, p.SatelliteFt, p.SpeedKt, p.TrackDeg, p.VerticalRateFtMin, Metres(flight.Points[flight.Before + i].AltM) }),
                        // Speeds in the air, for the eyes only. Null: not sent, or a day saved before they were kept
                        Air = t.Air is null ? null : AirSpeeds(t),
                        // Not recorded: from the stand to the first point, and from the last one to the stand
                        Before = flight.Points.Take(flight.Before).Select(p => Estimated(p, t.StartUtc)),
                        After  = flight.Points.TakeLast(flight.After).Select(p => Estimated(p, t.StartUtc)),
                        // On the ground until the first one, and from the second one (seconds after startUtc)
                        TakeoffS = Seconds(flight.Points.Take(flight.Before).LastOrDefault(p => p.OnGround), t.StartUtc),
                        LandingS = Seconds(flight.Points.TakeLast(flight.After).FirstOrDefault(p => p.OnGround), t.StartUtc),
                    };
                }),
            });
        })
        .WithName("GetHistoryTracks").AllowAnonymous()
        .WithSummary("Every passage of a period with all its points. seaLevelM is corrected like the live traffic, the other altitudes are as received. before and after are estimated, from and to a stand. rebuilt: the source has no track of this flight, it is made from positions 10 to 30 s apart.");

        grp.MapGet("noise", async (
            long from,
            PastNoiseService noise, TrackHistoryService history, Airports airports, ClaimsPrincipal user, CancellationToken ct, int minutes = MaxNoiseMinutes) =>
        {
            if (minutes is < 1 or > MaxNoiseMinutes || !Past(from, from + minutes * 60L))
                return Results.Problem($"Ask for {MaxNoiseMinutes} minutes at most, in the past.", statusCode: 400);
            var airport = airports.Current;
            if (from < await history.EarliestUtcAsync(airport, SignedIn(user), ct)) return TooOld(history, airport, user);
            return await noise.TimelineAsync(airport, from, minutes * 60, user.Id(), ct) is { } timeline ? Results.Ok(timeline) : Results.NoContent();
        })
        .WithName("GetHistoryNoise").AllowAnonymous()
        .WithSummary("Noise of every station for each second of a past period, like in GET /api/live. 204 without traffic data.");

        grp.MapGet("noise/at", async (
            double lat, double lon, long from,
            PastNoiseService noise, GroundElevationService ground, TrackHistoryService history, Airports airports,
            ClaimsPrincipal user, CancellationToken ct, int minutes = MaxNoiseMinutes) =>
        {
            if (minutes is < 1 or > MaxNoiseMinutes || !Past(from, from + minutes * 60L))
                return Results.Problem($"Ask for {MaxNoiseMinutes} minutes at most, in the past.", statusCode: 400);
            var airport = airports.Current;
            if (!(Math.Abs(lat - airport.Lat) <= MaxPlaceDeg && Math.Abs(lon - airport.Lon) * Math.Cos(airport.Lat * Math.PI / 180) <= MaxPlaceDeg))
                return Results.Problem("This place is too far from the airport.", statusCode: 400);
            if (from < await history.EarliestUtcAsync(airport, SignedIn(user), ct)) return TooOld(history, airport, user);

            // About 10 m: neighbours share the computation, and no exact address is kept.
            (lat, lon) = (Math.Round(lat, 4), Math.Round(lon, 4));
            var place = new VirtualNoisePoint(PlaceId, PlaceId, lat, lon, Enabled: true) { GroundM = await ground.AtAsync(lat, lon, ct) };
            return await noise.PlaceAsync(airport, place, from, minutes * 60, ct) is { } timeline ? Results.Ok(timeline) : Results.NoContent();
        })
        .WithName("GetHistoryPlaceNoise").AllowAnonymous()
        .WithSummary("Noise of any place near the airport for each second of a past period, like GET /api/history/noise. Computed, not saved.");

        grp.MapGet("density", async (FlightDensityService density, CancellationToken ct, int days = 30) =>
            !FlightDensityService.Periods.Contains(days) ? Results.Problem($"Ask for {string.Join(", ", FlightDensityService.Periods)} days.", statusCode: 400)
            : await density.OfAsync(days, ct) is { } found ? Results.Ok(found)
            : Results.Problem("No day is counted for this airport yet.", statusCode: 404))
        .WithName("GetHistoryDensity").AllowAnonymous()
        .WithSummary("How many flights passed near each square of the map over the last days, added up. No flight can be told from it: it is the same for everybody.");

        // The place comes in the body, never in the address of the request, which the logs keep: it is where somebody lives.
        grp.MapPost("place/report", async (
            AddressQuestion asked, AddressReportService reports, AddressReportBudget budget, IOptions<AddressReportOptions> options, Airports airports, HttpContext http, CancellationToken ct) =>
        {
            var airport = airports.Current;
            if (TooFar(asked.Lat, asked.Lon, airport, options.Value))
                return Results.Problem("This place is too far from the airport.", statusCode: 400);
            if (await reports.LastDayAsync(airport, ct) is not { } date) return Results.Problem("No recent day is saved for this airport.", statusCode: 404);
            if (!budget.Left) return Results.Problem("Too many addresses were computed today. Try again tomorrow.", statusCode: 503);
            http.Response.Headers.CacheControl = "private, no-store";
            return Results.Ok(await reports.OfAsync(airport, Math.Round(asked.Lat, 4), Math.Round(asked.Lon, 4), date, ct));
        })
        .WithName("GetAddressReport").AllowAnonymous().RequireRateLimiting(RateLimits.AddressReport)
        .WithSummary("The last recorded day at an address, free and without an account: aircraft overhead, and the noise of a station placed there. Computed, not saved.");

        // In the body for the same reason.
        grp.MapPost("place/flight", async (
            FlightQuestion asked, PastNoiseService noise, GroundElevationService ground, IOptions<AddressReportOptions> options,
            TrackHistoryService history, Airports airports, ClaimsPrincipal user, HttpContext http, CancellationToken ct) =>
        {
            var airport = airports.Current;
            if (TooFar(asked.Lat, asked.Lon, airport, options.Value)) return Results.Problem("This place is too far from the airport.", statusCode: 400);
            var (flight, refused) = await FlightAsync(history, airport, user, asked.Icao24 ?? "", asked.Start, ct);
            if (flight is null) return refused!;
            var (lat, lon) = (Math.Round(asked.Lat, 4), Math.Round(asked.Lon, 4));
            var place = new VirtualNoisePoint("address", "address", lat, lon, Enabled: true) { GroundM = await ground.AtAsync(lat, lon, ct) };
            http.Response.Headers.CacheControl = "private, no-store";
            return Results.Ok(await noise.FlightAtAsync(airport, place, flight, ct));
        })
        .WithName("GetFlightAtPlace").AllowAnonymous().RequireRateLimiting(RateLimits.Expensive)
        .WithSummary("The level that one past flight alone makes at an address, for each second it is heard there. Computed, not saved.");

        grp.MapGet("points/{id}/noise", async (
            string id, long from, long to,
            PastNoiseService noise, PointsDataService points, TrackHistoryService history, Airports airports,
            ClaimsPrincipal user, CancellationToken ct) =>
        {
            // The day when the clocks go back has 25 hours.
            if (!Past(from, to) || to - from > 25 * 3600) return Results.Problem("Ask for one day at most, in the past.", statusCode: 400);
            if (points.Find(id, user.Id()) is not { } point) return Results.NotFound();
            var airport = airports.Current;
            if (from < await history.EarliestUtcAsync(airport, SignedIn(user), ct)) return TooOld(history, airport, user);

            return Results.Ok(await noise.StationAsync(airport, point, from, to, ct));
        })
        .WithName("GetHistoryPointNoise").AllowAnonymous()
        .WithSummary("Noise of one station for each second of a past day, with its Lden and the aircraft heard.");

        grp.MapGet("points/{id}/levels", async (
            string id, PastNoiseService noise, PointsDataService points, Airports airports,
            ClaimsPrincipal user, CancellationToken ct, int days = 30) =>
        {
            if (days is < 1 or > 366) return Results.Problem("Ask for 1 to 366 days.", statusCode: 400);
            return points.Find(id, user.Id()) is { } point ? Results.Ok(await noise.PeriodAsync(airports.Current, point, days, ct)) : Results.NotFound();
        })
        .WithName("GetHistoryPointLevels").AllowAnonymous()
        .WithSummary("Lden of a public station over the last days, and of each of them, computed every morning. Means only, so the same for everybody.");

        grp.MapGet("points/{id}/night", async (
            string id, PastNoiseService noise, PointsDataService points, TrackHistoryService history, Airports airports,
            ClaimsPrincipal user, CancellationToken ct, DateOnly? date = null) =>
        {
            if (points.Find(id, user.Id()) is not { } point) return Results.NotFound();
            var airport  = airports.Current;
            var signedIn = SignedIn(user);
            var first    = TrackHistoryService.DateAt(airport, history.Now).AddDays(-await history.DaysBackAsync(airport, signedIn, ct));
            // A night starts one hour before the day it ends: a visitor has this hour too, here only.
            if (date < (signedIn ? first : first.AddDays(-1))) return TooOld(history, airport, user);
            return Results.Ok(await noise.NightAsync(airport, point, date, first, eveningBefore: !signedIn, ct));
        })
        .WithName("GetHistoryPointNight").AllowAnonymous()
        .WithSummary("One night at a station, from 23:00 to 07:00: the aircraft heard, and the longest time without any. The last complete one without a date, which is that of the evening.");

        grp.MapGet("footprint", async (
            string icao24, long at,
            PastNoiseService noise, VirtualNoiseComputerService computer, FootprintProfileService footprint,
            TrackHistoryService history, Airports airports, ClaimsPrincipal user, CancellationToken ct) =>
        {
            if (!Past(at, at + 1)) return Results.Problem("Ask for a moment in the past.", statusCode: 400);
            var airport = airports.Current;
            if (at < await history.EarliestUtcAsync(airport, SignedIn(user), ct)) return TooOld(history, airport, user);
            if (await noise.AircraftAsync(airport, icao24, at, ct) is not
                { State: { BaroAltitude: { } altitude, Latitude: { } lat, Longitude: { } lon } aircraft, Weather: var weather }) return Results.NotFound();

            var height = AircraftHeight.AboveGround_m(altitude, computer.GroundElevation_m(lat, lon));
            return Results.Ok(footprint.GetOrCompute(computer.ResolveAcousticParams(aircraft, height), height / 0.3048, weather,
                aircraft.Velocity ?? 0, aircraft.VerticalRate ?? 0));
        })
        .WithName("GetHistoryFootprint").AllowAnonymous()
        .WithSummary("Noise footprint of an aircraft at a past moment, like GET /api/traffic/{icao24}/footprint-profile.");

        grp.MapGet("flight/noise", async (
            string icao24, long start,
            PastNoiseService noise, TrackHistoryService history, Airports airports, ClaimsPrincipal user, CancellationToken ct) =>
        {
            var (flight, refused) = await FlightAsync(history, airports.Current, user, icao24, start, ct);
            return flight is null ? refused! : Results.Ok(await noise.FlightAsync(airports.Current, flight, user.Id(), ct));
        })
        .WithName("GetHistoryFlightNoise").AllowAnonymous()
        .WithSummary("The stations that a past flight made react, with the level of this flight alone, in the order it reached them.");

        grp.MapGet("route", async (
            string icao24, long start,
            TrackHistoryService history, Airports airports, FlightRouteService routes, ClaimsPrincipal user, CancellationToken ct) =>
        {
            var (flight, refused) = await FlightAsync(history, airports.Current, user, icao24, start, ct);
            return flight is null ? refused! : routes.OfPast(flight) is { } route ? Results.Ok(route) : Results.NoContent();
        })
        .WithName("GetHistoryRoute").AllowAnonymous()
        .WithSummary("Origin and destination of a past flight: usual route of its callsign, when its track agrees. 204 when unknown.");
    }

    private static bool TooFar(double lat, double lon, ActiveAirport airport, AddressReportOptions options)
        => !(Math.Abs(lat) <= 90 && Math.Abs(lon) <= 180) || Geo.HaversineKm(lat, lon, airport.Lat, airport.Lon) > options.MaxKm;

    /// <summary>The flight of this aircraft that starts at this second, or why this person cannot have it.</summary>
    private static async Task<(FlightTrack? Flight, IResult? Refused)> FlightAsync(
        TrackHistoryService history, ActiveAirport airport, ClaimsPrincipal user, string icao24, long start, CancellationToken ct)
    {
        // A flight shown to this person can have started a little before their first day.
        var earliest = await history.EarliestUtcAsync(airport, SignedIn(user), ct);
        if (start < earliest - 6 * 3600) return (null, TooOld(history, airport, user));
        if (start > DateTimeOffset.UtcNow.ToUnixTimeSeconds()) return (null, Results.NotFound());

        // Far enough to have the end of a flight that is cut at midnight UTC.
        var flight = (await history.ReadAsync(airport, start, start + 3 * 3600, ct)).Tracks
            .FirstOrDefault(t => t.StartUtc == start && t.Icao24.Equals(icao24, StringComparison.OrdinalIgnoreCase));
        return flight is null ? (null, Results.NotFound()) : flight.EndUtc <= earliest ? (null, TooOld(history, airport, user)) : (flight, null);
    }

    /// <summary>Seconds after startUtc, indicated and true speed (kt), Mach. Not each point: what changes slowly is read between them.</summary>
    public static List<double?[]> AirSpeeds(FlightTrack t)
    {
        const double step = 10;
        var (rows, last) = (new List<double?[]>(), double.NegativeInfinity);
        foreach (var p in TrackPoints.Read(t.Points, t.StartUtc, t.Air))
        {
            if (p is { TrueKt: null, Mach: null } && (p.IndicatedKt is null || p.Utc - last < step)) continue;
            rows.Add([Math.Round(p.Utc - t.StartUtc, 1), p.IndicatedKt, p.TrueKt, p.Mach]);
            last = p.Utc;
        }
        return rows;
    }

    private static double? Metres(double? altitude) => altitude is { } m ? Math.Round(m) : null;

    private static double?[] Estimated(TrajectoryPoint p, long startUtc) =>
    [
        Math.Round((p.TimestampUtc - DateTime.UnixEpoch).TotalSeconds - startUtc, 1), Math.Round(p.Lat, 6), Math.Round(p.Lon, 6), null, null,
        Tenth(p.SpeedMs / 0.514444), Tenth(p.TrackDeg), Metres(p.VerticalRateMs / 0.00508), Metres(p.AltM),
    ];

    private static double? Tenth(double? value) => value is { } v ? Math.Round(v, 1) : null;

    private static double? Seconds(TrajectoryPoint? p, long startUtc)
        => p is null ? null : Math.Round((p.TimestampUtc - DateTime.UnixEpoch).TotalSeconds - startUtc, 1);

    /// <summary>A real period that is over.</summary>
    private static bool Past(long from, long to) => from > 0 && to > from && to <= DateTimeOffset.UtcNow.ToUnixTimeSeconds();

    private static IResult TooOld(TrackHistoryService history, ActiveAirport airport, ClaimsPrincipal user) => SignedIn(user)
        ? Results.Problem($"The history starts on {history.FirstKept(airport):yyyy-MM-dd}.", statusCode: 403)
        : Results.Problem("Sign in to go further back.", statusCode: 401);

    private static bool SignedIn(ClaimsPrincipal user) => user.Identity?.IsAuthenticated == true;
}

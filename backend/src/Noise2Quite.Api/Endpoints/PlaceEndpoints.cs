using System.Globalization;
using System.Security.Claims;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Endpoints;

/// <summary>
/// "Which aircraft was that?" and the flights seen from an address, from Premium. The place comes in the body, never in
/// the address of the request, which the logs keep: it is where somebody lives. It is saved nowhere.
/// </summary>
public static class PlaceEndpoints
{
    /// <param name="At">Unix seconds: when it was heard.</param>
    /// <param name="Minutes">Before and after that time.</param>
    public sealed record AircraftQuestion(double Lat, double Lon, long At, int Minutes = 10);
    /// <param name="Date">Day at the airport, yyyy-MM-dd.</param>
    public sealed record DayQuestion(double Lat, double Lon, string? Date);

    private const int    MaxMinutes  = 30;
    /// <summary>About 45 km: nothing is recorded further.</summary>
    private const double MaxPlaceDeg = 0.4;
    /// <summary>A flight that stays further than this is an answer only when it was heard.</summary>
    private const double Near_m      = 4_000;
    /// <summary>A pass that starts or ends just outside the period is read whole.</summary>
    private const int    Around      = 120;
    /// <summary>People remember a time roughly: a minute away from it weighs as much as this many decibels.</summary>
    private const double PerMinute_dB = 1;

    public static void MapPlaceEndpoints(this WebApplication app)
    {
        var grp = app.MapGroup("/api/history/place").WithTags("History").RequireRateLimiting(RateLimits.Expensive).RequireAuthorization(Policies.IdentifyAircraft)
            .AddEndpointFilter(async (context, next) =>
                context.HttpContext.RequestServices.GetRequiredService<IOptions<TrackHistoryOptions>>().Value.Enabled
                    ? await next(context)
                    : Results.Problem("The history is not configured on this server.", statusCode: 503));

        grp.MapPost("aircraft", async (
            AircraftQuestion asked, PastNoiseService noise, TrafficKindService kinds, GroundElevationService ground, TrackHistoryService history,
            AirportSwitchService airports, CancellationToken ct) =>
        {
            var airport = airports.Current;
            if (asked.Minutes is < 1 or > MaxMinutes) return Results.Problem($"Ask for {MaxMinutes} minutes around a time at most.", statusCode: 400);
            var now = history.Now.ToUnixTimeSeconds();
            if (asked.At <= 0 || asked.At > now) return Results.Problem("Ask for a moment in the past.", statusCode: 400);
            if (PlaceOf(airport, asked.Lat, asked.Lon) is not { } at) return TooFar();
            var (from, to) = (asked.At - asked.Minutes * 60L, Math.Min(now, asked.At + asked.Minutes * 60L));
            if (from < await history.EarliestUtcAsync(airport, true, ct)) return Results.Problem($"The history goes back {history.MemberDays} days.", statusCode: 403);

            var place = new VirtualNoisePoint("place", "place", at.Lat, at.Lon, Enabled: true) { GroundM = await ground.AtAsync(at.Lat, at.Lon, ct) };
            var (flights, passes, gaps) = await noise.PlacePassesAsync(airport, place, from - Around, (int)(to - from) + 2 * Around, ct);
            var flightOf = NoiseLinks.Finder(flights.Select(f => f.Track).ToList());
            // One aircraft that comes back is heard twice by the same flight: the loudest counts.
            var heard = passes.Select(p => (Pass: p, Flight: flightOf(p))).Where(p => p.Flight is not null)
                .GroupBy(p => p.Flight!).ToDictionary(g => g.Key, g => g.MaxBy(p => p.Pass.Lmax_dB).Pass);

            var found = flights.Where(f => kinds.IsAircraft(f.Track.Icao24, onGround: false))
                .Select(f => (Flight: f.Track, Near: Approach.Of(f, at.Lat, at.Lon, place.GroundM ?? airport.ElevationM, Time(from), Time(to)), Heard: heard.GetValueOrDefault(f.Track)))
                .Where(f => f.Near is not null && (f.Heard is { } h ? Unix(h.LoudestUtc) >= from && Unix(h.LoudestUtc) <= to : f.Near.Distance_m <= Near_m))
                // The heard ones first: the loudest, and the nearest to the time given.
                .OrderByDescending(f => f.Heard is not null)
                .ThenByDescending(f => f.Heard is { } h ? h.Lmax_dB - Math.Abs(Unix(h.LoudestUtc) - asked.At) / 60.0 * PerMinute_dB : -f.Near!.Distance_m)
                .ToList();
            return Results.Ok(new
            {
                Airport = airport.Icao, airport.Timezone, FromUtc = from, ToUtc = to, PassLevelDb = place.Settings.PassLevelDb,
                // Without data, "no aircraft" would be false.
                Gaps = gaps.Where(g => g.ToUtc > from && g.FromUtc < to).Select(g => new HistoryGap(Math.Max(g.FromUtc, from), Math.Min(g.ToUtc, to))),
                Missing  = await MissingAsync(history, airport, asked.At, ct),
                Aircraft = found.Select(f => new
                {
                    Id = $"{f.Flight.StartUtc}_{f.Flight.Icao24}", f.Flight.Icao24, f.Flight.Callsign, f.Flight.AircraftType, f.Flight.Registration, f.Flight.Kind, f.Flight.StartUtc, f.Flight.Rebuilt,
                    NearestUtc = Unix(f.Near!.Utc), Distance_m = Math.Round(f.Near.Distance_m), Side_m = Math.Round(f.Near.Side_m), Height_m = Math.Round(f.Near.Height_m), f.Near.Overhead, f.Near.Estimated,
                    f.Heard?.Lmax_dB, LoudestUtc = f.Heard is { } h ? Unix(h.LoudestUtc) : (long?)null, f.Heard?.DurationSeconds,
                }),
            });
        })
        .WithName("AskWhichAircraft")
        .WithSummary("The aircraft heard at a place around a past time, or that came near it: where and when each was the nearest, and its computed level there.");

        grp.MapPost("day", async (
            DayQuestion asked, PastTrafficService traffic, TrafficKindService kinds, GroundElevationService ground, TrackHistoryService history,
            AirportSwitchService airports, CancellationToken ct) =>
        {
            var airport = airports.Current;
            if (!DateOnly.TryParseExact(asked.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)
                || date >= TrackHistoryService.DateAt(airport, history.Now)) return Results.Problem("Ask for a past day, as yyyy-MM-dd.", statusCode: 400);
            if (PlaceOf(airport, asked.Lat, asked.Lon) is not { } at) return TooFar();
            var (from, to) = TrackHistoryService.PeriodOf(airport, date);
            if (from < await history.EarliestUtcAsync(airport, true, ct)) return Results.Problem($"The history goes back {history.MemberDays} days.", statusCode: 403);

            var height = await ground.AtAsync(at.Lat, at.Lon, ct) ?? airport.ElevationM;
            // The estimated ends of a flight go beyond its record.
            var period = await history.ReadAsync(airport, from - 240, to + 240, ct);
            var over   = period.Tracks.Where(t => kinds.IsAircraft(t.Icao24, onGround: false))
                // Its whole track, so that a flight in the air at midnight counts once, on the day when it was the nearest.
                .Select(t => (t.Kind, Near: Approach.Of(traffic.Of(t, period.Weather), at.Lat, at.Lon, height, DateTime.MinValue, DateTime.MaxValue)))
                .Where(f => f.Near is { Overhead: true } n && Unix(n.Utc) >= from && Unix(n.Utc) < to).OrderBy(f => f.Near!.Utc).ToList();
            return Results.Ok(new
            {
                asked.Date, FromUtc = from, ToUtc = to,
                Gaps     = period.Gaps.Where(g => g.ToUtc > from && g.FromUtc < to).Select(g => new HistoryGap(Math.Max(g.FromUtc, from), Math.Min(g.ToUtc, to))),
                Overhead = over.Select(f => new { Utc = Unix(f.Near!.Utc), f.Kind, Height_m = Math.Round(f.Near.Height_m) }),
            });
        })
        .WithName("CountAircraftOverhead")
        .WithSummary("The flights of a past day that went over a place: seen at 48.5° or more above the horizon, no higher than 7,000 ft (CAP 1498).");
    }

    /// <summary>To about 10 m, or null when nothing is recorded there.</summary>
    private static (double Lat, double Lon)? PlaceOf(ActiveAirport airport, double lat, double lon)
        => Math.Abs(lat - airport.Lat) <= MaxPlaceDeg && Math.Abs(lon - airport.Lon) * Math.Cos(airport.Lat * Math.PI / 180) <= MaxPlaceDeg
            ? (Math.Round(lat, 4), Math.Round(lon, 4)) : null;

    private static IResult TooFar() => Results.Problem("This place is too far from the airport.", statusCode: 400);

    /// <summary>Aircraft seen that day without a track: one of them can be the answer.</summary>
    private static async Task<int> MissingAsync(TrackHistoryService history, ActiveAirport airport, long utc, CancellationToken ct)
    {
        var date = TrackHistoryService.DateAt(airport, DateTimeOffset.FromUnixTimeSeconds(utc));
        return (await history.DaysAsync(airport, true, ct)).FirstOrDefault(d => d.Date == date)?.Missing ?? 0;
    }

    private static long Unix(DateTime utc) => (long)Math.Floor((utc - DateTime.UnixEpoch).TotalSeconds);
    private static DateTime Time(long utc) => DateTimeOffset.FromUnixTimeSeconds(utc).UtcDateTime;
}

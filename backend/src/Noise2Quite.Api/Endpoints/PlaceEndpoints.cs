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
    /// <param name="Minutes">Before and after that time. Null: as in the settings.</param>
    public sealed record AircraftQuestion(double Lat, double Lon, long At, int? Minutes = null);
    /// <param name="Date">Day at the airport, yyyy-MM-dd.</param>
    public sealed record DayQuestion(double Lat, double Lon, string? Date);

    /// <summary>About 45 km: nothing is recorded further.</summary>
    private const double MaxPlaceDeg = 0.4;
    public static void MapPlaceEndpoints(this WebApplication app)
    {
        var grp = app.MapGroup("/api/history/place").WithTags("History").RequireRateLimiting(RateLimits.Expensive).RequireAuthorization(Policies.IdentifyAircraft)
            .AddEndpointFilter(async (context, next) =>
                context.HttpContext.RequestServices.GetRequiredService<IOptions<TrackHistoryOptions>>().Value.Enabled
                    ? await next(context)
                    : Results.Problem("The history is not configured on this server.", statusCode: 503));

        grp.MapGet("options", async (SettingStore settings, CancellationToken ct) =>
                await settings.GetAsync<PlaceSettings>(ct) is var s ? Results.Ok(new { s.DefaultMinutes, s.MaxMinutes, s.OverheadDeg, s.OverheadMaxHeightM }) : null)
            .WithName("WhichAircraftOptions").WithSummary("What can be asked, and what overhead means here.");

        grp.MapPost("aircraft", async (
            AircraftQuestion asked, PlaceService places, SettingStore settings, TrackHistoryService history, Airports airports, CancellationToken ct) =>
        {
            var with    = await settings.GetAsync<PlaceSettings>(ct);
            var minutes = asked.Minutes ?? with.DefaultMinutes;
            var airport = airports.Current;
            if (minutes < 1 || minutes > with.MaxMinutes) return Results.Problem($"Ask for {with.MaxMinutes} minutes around a time at most.", statusCode: 400);
            var now = history.Now.ToUnixTimeSeconds();
            if (asked.At <= 0 || asked.At > now) return Results.Problem("Ask for a moment in the past.", statusCode: 400);
            if (PlaceOf(airport, asked.Lat, asked.Lon) is not { } at) return TooFar();
            var (from, to) = (asked.At - minutes * 60L, Math.Min(now, asked.At + minutes * 60L));
            if (from < await history.EarliestUtcAsync(airport, true, ct)) return Results.Problem($"The history starts on {history.FirstKept(airport):yyyy-MM-dd}.", statusCode: 403);

            var evidence = await places.EvidenceAsync(airport, at.Lat, at.Lon, from, to, with, ct);
            var found    = PlaceService.Rank(evidence, asked.At, from, to, with);
            return Results.Ok(new
            {
                Airport = airport.Icao, airport.Timezone, FromUtc = from, ToUtc = to, with.PassLevelDb,
                // Without data, "no aircraft" would be false.
                Gaps = evidence.Gaps.Where(g => g.ToUtc > from && g.FromUtc < to).Select(g => new HistoryGap(Math.Max(g.FromUtc, from), Math.Min(g.ToUtc, to))),
                Missing  = await MissingAsync(history, airport, asked.At, ct),
                Aircraft = found.Select(f => new
                {
                    Id = $"{f.Flight.Track.StartUtc}_{f.Flight.Track.Icao24}", f.Flight.Track.Icao24, f.Flight.Track.Callsign, f.Flight.Track.AircraftType, f.Flight.Track.Registration, f.Flight.Track.Kind, f.Flight.Track.StartUtc, f.Flight.Track.Rebuilt,
                    NearestUtc = PlaceService.Unix(f.Near.Utc), Distance_m = Math.Round(f.Near.Distance_m), Side_m = Math.Round(f.Near.Side_m), Height_m = Math.Round(f.Near.Height_m), Overhead = with.Overhead(f.Near), f.Near.Estimated,
                    f.Heard?.Lmax_dB, LoudestUtc = f.Heard is { } h ? PlaceService.Unix(h.LoudestUtc) : (long?)null, f.Heard?.DurationSeconds,
                    Path = PlaceService.PathOf(evidence, f, with.PathSeconds),
                }),
            });
        })
        .WithName("AskWhichAircraft")
        .WithSummary("The aircraft heard at a place around a past time, or that came near it: where and when each was the nearest, and its computed level there.");

        grp.MapPost("day", async (
            DayQuestion asked, PlaceService places, SettingStore settings, TrackHistoryService history, Airports airports, CancellationToken ct) =>
        {
            var airport = airports.Current;
            if (!DateOnly.TryParseExact(asked.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)
                || date >= TrackHistoryService.DateAt(airport, history.Now)) return Results.Problem("Ask for a past day, as yyyy-MM-dd.", statusCode: 400);
            if (PlaceOf(airport, asked.Lat, asked.Lon) is not { } at) return TooFar();
            var (from, to) = TrackHistoryService.PeriodOf(airport, date);
            if (from < await history.EarliestUtcAsync(airport, true, ct)) return Results.Problem($"The history starts on {history.FirstKept(airport):yyyy-MM-dd}.", statusCode: 403);

            var with = await settings.GetAsync<PlaceSettings>(ct);
            var (flights, gaps) = await places.DayAsync(airport, at.Lat, at.Lon, date, ct);
            return Results.Ok(new
            {
                asked.Date, FromUtc = from, ToUtc = to,
                Gaps     = gaps,
                Overhead = flights.Where(f => with.Overhead(f.Near)).Select(f => new { Utc = PlaceService.Unix(f.Near.Utc), f.Kind, Height_m = Math.Round(f.Near.Height_m) }),
            });
        })
        .WithName("CountAircraftOverhead")
        .WithSummary("The flights of a past day that went over a place: seen high enough above the horizon, and not too high (CAP 1498 by default).");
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
}

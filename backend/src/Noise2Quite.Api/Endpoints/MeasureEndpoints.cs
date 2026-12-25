using System.Text;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Endpoints;

/// <summary>
/// Levels measured by the real sound level meters of the airport: pushed by collectors that hold a key,
/// followed by the administrators. Nothing of it is sent to visitors.
/// </summary>
public static class MeasureEndpoints
{
    private const int MaxBytes = 1_000_000;

    public static void MapMeasureEndpoints(this IEndpointRouteBuilder app)
    {
        // Open to who holds the key of the collectors, which is checked here: a collector has no account.
        app.MapPost("/api/measures/{icao}", Push).AllowAnonymous().WithTags("Measures").WithName("PushMeasures")
            .RequireRateLimiting(RateLimits.Expensive)
            .WithSummary("A collector sends measured levels: lines 'station,unixSeconds,dB,code', key in the header X-Collector-Key.")
            .Produces(200).Produces(400).Produces(401).Produces(404).Produces(507);

        var group = app.MapGroup("/api/admin/measures").WithTags("Admin").RequireAuthorization(Policies.AdminPanel)
            .AddEndpointFilter(async (context, next) =>
                await context.HttpContext.RequestServices.GetRequiredService<AdminGuard>().TokenIsCurrentAsync() ? await next(context) : Results.Unauthorized());

        group.MapGet("", async (MeasureStore store, AirportSwitchService airports, CancellationToken ct) =>
            {
                var airport = airports.Current;
                var key = await store.KeyAsync(airport.Icao, ct);
                var feed = await store.FeedAsync(airport.Icao, ct);
                return Results.Ok(new
                {
                    airport = airport.Icao, timezone = Zone(airport).Id, now = DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
                    keyCreatedUtc = key?.CreatedUtc, feed.Collectors, log = feed.Log.AsEnumerable().Reverse(),
                    store = await store.OverviewAsync(airport.Icao, Zone(airport), ct),
                });
            })
            .WithName("AdminMeasures").WithSummary("State of the collection: collectors, days stored, latest level of each meter.");

        group.MapGet("days/{date}", async (string date, MeasureStore store, AirportSwitchService airports, CancellationToken ct)
                => DateOnly.TryParseExact(date, "yyyy-MM-dd", out var day) && await store.DayAsync(airports.Current.Icao, day, Zone(airports.Current), ct) is { } found
                    ? Results.Ok(found) : Results.NotFound())
            .WithName("AdminMeasureDay").RequireRateLimiting(RateLimits.Expensive)
            .WithSummary("A local day of every meter: five-minute steps, indicators and holes.");

        group.MapGet("stations/{station:int}/hours/{hour:long}", async (int station, long hour, MeasureStore store, AirportSwitchService airports, CancellationToken ct)
                => await store.HourAsync(airports.Current.Icao, station, hour, ct) is { } levels ? Results.Ok(new { station, start = hour * 3600, levels }) : Results.NotFound())
            .WithName("AdminMeasureHour").WithSummary("One hour of one meter, second by second.");

        group.MapGet("stations/{station:int}/days/{date}/csv", async (int station, string date, MeasureStore store, AirportSwitchService airports, CancellationToken ct)
                => DateOnly.TryParseExact(date, "yyyy-MM-dd", out var day) && await store.CsvAsync(airports.Current.Icao, station, day, Zone(airports.Current), ct) is { } csv
                    ? Results.File(Encoding.ASCII.GetBytes(csv), "text/csv", $"{airports.Current.Icao}-{station}-{date}.csv") : Results.NotFound())
            .WithName("AdminMeasureCsv").RequireRateLimiting(RateLimits.Expensive)
            .WithSummary("The seconds of a local day of one meter, as a file.");

        group.MapPost("key", async (MeasureStore store, AirportSwitchService airports, AdminGuard guard, CancellationToken ct) =>
            {
                var key = await store.NewKeyAsync(airports.Current.Icao, ct);
                guard.Done("NewMeasureKey", airports.Current.Icao);
                return Results.Ok(new { key });
            })
            .WithName("AdminNewMeasureKey").RequireAuthorization(Policies.ManagePublicVnp)
            .WithSummary("Make the key of the collectors. It is shown once and replaces the former one.");

        group.MapDelete("key", async (MeasureStore store, AirportSwitchService airports, AdminGuard guard, CancellationToken ct) =>
            {
                if (!await store.RemoveKeyAsync(airports.Current.Icao, ct)) return Results.NotFound();
                guard.Done("RemoveMeasureKey", airports.Current.Icao);
                return Results.NoContent();
            })
            .WithName("AdminRemoveMeasureKey").RequireAuthorization(Policies.ManagePublicVnp)
            .WithSummary("Remove the key: no collector can send any more.");

        group.MapDelete("days/{date}", async (string date, MeasureStore store, AirportSwitchService airports, AdminGuard guard, CancellationToken ct) =>
            {
                if (!DateOnly.TryParseExact(date, "yyyy-MM-dd", out var day)) return Results.NotFound();
                var removed = await store.RemoveDayAsync(airports.Current.Icao, day, Zone(airports.Current), ct);
                if (removed == 0) return Results.NotFound();
                guard.Done("RemoveMeasureDay", airports.Current.Icao, $"{date}: {removed} station hours");
                return Results.NoContent();
            })
            .WithName("AdminRemoveMeasureDay").RequireAuthorization(Policies.ManagePublicVnp)
            .WithSummary("Remove the measures of a local day.");
    }

    private static TimeZoneInfo Zone(ActiveAirport airport)
        => airport.Timezone.Length > 0 && TimeZoneInfo.TryFindSystemTimeZoneById(airport.Timezone, out var zone) ? zone : TimeZoneInfo.Utc;

    private static async Task<IResult> Push(string icao, HttpRequest request, MeasureStore store, AirportSwitchService airports, CancellationToken ct,
        string collector = "main", string? note = null)
    {
        icao = icao.ToUpperInvariant();
        // The same answer whether the airport, the key or both are wrong.
        if (icao != airports.Current.Icao || !await store.KeyIsRightAsync(icao, request.Headers["X-Collector-Key"].FirstOrDefault(), ct)) return Results.Unauthorized();
        if (collector.Length is 0 or > 16 || !collector.All(char.IsAsciiLetterOrDigit)) return Results.BadRequest(new { error = "The name of a collector has 1 to 16 letters or digits." });
        if (request.ContentLength is > MaxBytes) return Results.BadRequest(new { error = "Too much at a time." });

        using var body = new MemoryStream();
        var buffer = new byte[32_768];
        for (int read; (read = await request.Body.ReadAsync(buffer, ct)) > 0;)
        {
            if (body.Length + read > MaxBytes) return Results.BadRequest(new { error = "Too much at a time." });
            body.Write(buffer, 0, read);
        }
        var (done, error) = await store.AddAsync(icao, collector, note, Encoding.UTF8.GetString(body.GetBuffer(), 0, (int)body.Length), ct);
        if (done is null) return Results.Json(new { error }, statusCode: error!.StartsWith("The store is full") ? StatusCodes.Status507InsufficientStorage : 400);
        return Results.Ok(new { done.Lines, done.Accepted, done.Duplicates, done.Rejected });
    }
}

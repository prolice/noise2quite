using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Endpoints;

/// <param name="Shipped">Its first sheet comes with the application: it cannot be deleted.</param>
/// <param name="Default">The one of an address without an airport: it stays open.</param>
/// <param name="Stands">Of the ground map; null without one.</param>
/// <param name="GroundOnline">The ground map was read online, not shipped.</param>
/// <param name="Routes">The published routes were loaded.</param>
/// <param name="Charts">Official charts are asked from who wants to see the routes.</param>
/// <param name="LastDay">The latest of the last days whose flights are saved.</param>
public sealed record AirportState(AirportSheet Sheet, bool Shipped, bool Default, AirportKnows Knows, int Stations, int? Stands, bool GroundOnline, bool Routes, bool Charts, DateOnly? LastDay);
/// <param name="Known">False: its code is not in the world list, everything is to be filled in.</param>
public sealed record AirportProposal(AirportSheet Sheet, bool Known);
public sealed record SurveyAnswer(IReadOnlyList<AirportRunway> Runways, int Taxiways, int Stands, string Source);

/// <summary>The assistant that adds an airport: its sheet, its ground map, then its opening. Its stations go through /api/points/admin.</summary>
public static class AirportSheetEndpoints
{
    private const string NotHere = "This airport is not on the site.";

    public static void MapAirportSheetEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/admin/airports").WithTags("Admin").RequireAuthorization(Policies.AdminPanel)
            .AddEndpointFilter(async (context, next) =>
                await context.HttpContext.RequestServices.GetRequiredService<AdminGuard>().TokenIsCurrentAsync() ? await next(context) : Results.Unauthorized());

        group.MapGet("", async (Airports airports, IServiceProvider services, CancellationToken ct) =>
            {
                var all = new List<AirportState>();
                foreach (var a in airports.All) all.Add(await StateAsync(a, services, ct));
                return Results.Ok(all);
            })
            .WithName("AdminAirports").WithSummary("Every airport of the site, those being prepared included, with what is known of each.");

        group.MapGet("{icao}/proposal", async (string icao, Airports airports, AirportsDatService world, GroundElevationService ground, CancellationToken ct) =>
            {
                var code = icao.ToUpperInvariant();
                if (!AirportProceduresService.IsIcao(code)) return Problem("Give the four characters of the airport.");
                if (airports.Find(code) is not null) return Results.Problem("This airport is already on the site.", statusCode: 409);
                if (world.FindByIcao(code) is not { } r) return Results.Ok(new AirportProposal(new AirportSheet { Icao = code }, false));
                return Results.Ok(new AirportProposal(new AirportSheet
                {
                    Icao = code, Iata = r.Iata is { Length: 3 } ? r.Iata : null, Name = r.Name, City = r.City, Country = r.Country, Lat = Math.Round(r.Lat, 6), Lon = Math.Round(r.Lon, 6),
                    Timezone = TimeZoneInfo.TryFindSystemTimeZoneById(r.Timezone, out _) ? r.Timezone : "",
                    ElevationM = Math.Round(r.ElevationM ?? await ground.AtAsync(r.Lat, r.Lon, ct) ?? 0, 1),
                }, true));
            })
            .WithName("AdminAirportProposal").RequireRateLimiting(RateLimits.Expensive).WithSummary("The sheet of an airport that is not on the site yet, filled in from the world list.");

        group.MapPut("{icao}", async (string icao, AirportSheet sheet, Airports airports, IServiceProvider services, AdminGuard guard, CancellationToken ct) =>
            {
                if (sheet is null || !sheet.Icao.Equals(icao, StringComparison.Ordinal)) return Problem("Give the four characters of the airport.");
                if (sheet.Error() is { } error) return Problem(error);
                if (!sheet.Open && sheet.Icao == Airports.DefaultIcao) return Problem("The first airport of the site stays open.");
                var before = airports.Find(icao);
                await airports.SaveAsync(sheet, ct);
                guard.Done("SetAirport", sheet.Icao, before is null ? "added" : before.Open == sheet.Open ? "changed" : sheet.Open ? "opened" : "closed");
                return Results.Ok(await StateAsync(airports.Find(icao)!, services, ct));
            })
            .WithName("AdminSetAirport").RequireAuthorization(Policies.SwitchAirport).WithSummary("Save the sheet of an airport: added, changed, opened to visitors or closed.");

        group.MapPost("{icao}/ground", async (string icao, Airports airports, AirportSurvey survey, AdminGuard guard, CancellationToken ct) =>
            {
                if (airports.Find(icao) is not { } airport) return Results.NotFound(new { error = NotHere });
                if (await survey.AskAsync(airport.Lat, airport.Lon, ct) is not { } answer) return Results.Problem("OpenStreetMap does not answer. Try again in a few minutes.", statusCode: 502);
                Survey? read;
                try { read = AirportSurvey.Read(answer, airport.Lat, airport.Lon); }
                catch (Exception ex) when (ex is System.Text.Json.JsonException or KeyNotFoundException or InvalidOperationException) { return Results.Problem("The answer of OpenStreetMap could not be read.", statusCode: 502); }
                if (read is null) return Problem("OpenStreetMap has no runway within 4 km of this position.");
                await airports.SaveGroundAsync(airport.Icao, read.Map, ct);
                guard.Done("SetAirportGround", airport.Icao, $"{read.Runways.Count} runways, {read.Taxiways} taxiways, {read.Stands} stands");
                return Results.Ok(new SurveyAnswer(read.Runways, read.Taxiways, read.Stands, AirportSurvey.Source));
            })
            .WithName("AdminReadAirportGround").RequireAuthorization(Policies.SwitchAirport).RequireRateLimiting(RateLimits.Expensive)
            .WithSummary("Read the runways, taxiways and stands in OpenStreetMap and keep them. The runways are proposed for the sheet, which does not change.");

        group.MapDelete("{icao}", async (string icao, Airports airports, PointsDataService points, AdminGuard guard, CancellationToken ct) =>
            {
                if (airports.Find(icao) is not { } airport) return Results.NotFound(new { error = NotHere });
                if (airports.IsShipped(icao)) return Problem("This airport comes with the application.");
                if (airport.Open) return Problem("Close this airport first.");
                using (airports.Use(airport))
                    if (points.GetAllRaw().Count > 0) return Problem("Delete its stations first.");
                await airports.ForgetAsync(airport.Icao, ct);
                guard.Done("DeleteAirport", airport.Icao);
                return Results.NoContent();
            })
            .WithName("AdminDeleteAirport").RequireAuthorization(Policies.SwitchAirport).WithSummary("Delete an airport being prepared, without stations.");
    }

    private static IResult Problem(string why) => Results.Problem(why, statusCode: 400);

    private static async Task<AirportState> StateAsync(ActiveAirport a, IServiceProvider services, CancellationToken ct)
    {
        var (airports, history) = (services.GetRequiredService<Airports>(), services.GetRequiredService<TrackHistoryService>());
        using var here = airports.Use(a);
        var ground = services.GetRequiredService<AirportGround>().Of(a.Icao);
        DateOnly? last = null;
        try
        {
            var today = TrackHistoryService.DateAt(a, history.Now);
            // Yesterday is saved in the morning only; more would mean many reads for an airport without flights.
            for (var back = 1; back <= 3 && last is null; back++)
                if (await history.IsSavedAsync(a, today.AddDays(-back), ct)) last = today.AddDays(-back);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            services.GetRequiredService<ILoggerFactory>().CreateLogger(nameof(AirportSheetEndpoints)).LogWarning(ex, "[Airports] The saved days of {Icao} could not be read", a.Icao);
        }
        return new(a.Sheet, airports.IsShipped(a.Icao), a.Icao == Airports.DefaultIcao, services.GetRequiredService<AirportView>().Of(a).Knows!,
            services.GetRequiredService<PointsDataService>().VisibleTo(null).Count, ground?.StandCount, airports.GroundOf(a.Icao) is not null,
            await services.GetRequiredService<AirportProceduresService>().ReadAsync(a.Icao, ct) is not null,
            await services.GetRequiredService<RouteProofService>().DocumentsAsync(a.Icao, ct) is not null, last);
    }
}

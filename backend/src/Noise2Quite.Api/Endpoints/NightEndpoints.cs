using System.Net;
using System.Security.Claims;
using Microsoft.Azure.Cosmos;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Corridors;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Endpoints;

/// <summary>Console of the work done every morning by Noise2Quite.TrackAgent: seen by the administrators, asked again by those who manage the public stations.</summary>
public static class NightEndpoints
{
    public static void MapNightEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/admin/nights").WithTags("Admin").RequireAuthorization(Policies.AdminPanel)
            .AddEndpointFilter(async (context, next) =>
            {
                var services = context.HttpContext.RequestServices;
                if (!await services.GetRequiredService<AdminGuard>().TokenIsCurrentAsync()) return Results.Unauthorized();
                return services.GetRequiredService<IOptions<TrackHistoryOptions>>().Value.Enabled
                    ? await next(context) : Results.Problem("The history is not configured on this server.", statusCode: 503);
            });

        group.MapGet("", async (NightConsoleService nights, CancellationToken ct, int days = 0)
                => days is 0 or 7 or 14 ? Results.Ok(await nights.OverviewAsync(days, ct)) : Results.Problem("Ask for 7 or 14 days, or for all those kept.", statusCode: 400))
            .WithName("AdminNights").WithSummary("Each past day: flights saved, noise computed at each public station, and which aircraft made it.");

        group.MapGet("runs", async (NightConsoleService nights, CancellationToken ct) =>
            {
                try { return Results.Ok(await nights.RunsAsync(ct)); }
                catch (CosmosException ex) when (NotReady(ex)) { return NotAllowed(); }
            })
            .WithName("AdminNightRuns").WithSummary("The latest runs of the agent, what waits, and the next one.");

        group.MapGet("runs/{id}", async (string id, NightConsoleService nights, CancellationToken ct)
                => await nights.RunAsync(id, ct) is { } run ? Results.Ok(run) : Results.NotFound())
            .WithName("AdminNightRun").WithSummary("One run with the lines of its journal.");

        group.MapGet("report", (AirportReportService report) => Results.Ok(report.Head()))
            .WithName("AdminAirportReport").WithSummary("What the report of the whole airport can cover: days, stations, runways.");

        group.MapGet("report/{date}", async (DateOnly date, AirportReportService report, CancellationToken ct)
                => await report.DayAsync(date, ct) is { } day ? Results.Ok(day) : Results.Problem("This day is not past, or no longer kept.", statusCode: 400))
            .WithName("AdminAirportReportDay").WithSummary("One day of the report of the whole airport: every station, every flight heard.");

        MapRouteCheck(group);

        group.MapPost("runs", async (NightAsk ask, NightConsoleService nights, AdminGuard guard, ClaimsPrincipal user, CancellationToken ct) =>
            {
                try
                {
                    var answer = await nights.AskAsync(ask, user.FindFirstValue("username"), ct);
                    if (answer == NightAnswer.Asked) guard.Done("AskNightRun", "agent", $"{ask.From:yyyy-MM-dd} to {ask.To:yyyy-MM-dd}, flights {ask.Flights}, only missing {ask.OnlyMissing}, {(ask.Days is { } some ? $"only {some.Count} of these days, " : "")}stations {(ask.PointIds is { } ids ? string.Join(", ", ids) : "all")}");
                    return answer switch
                    {
                        NightAnswer.Asked     => Results.Accepted(),
                        NightAnswer.Busy      => Results.Problem("A run is already in progress or waiting. Try again when it has ended.", statusCode: 409),
                        NightAnswer.NoStation => Results.NotFound(),
                        NightAnswer.NotRecorded => Results.Problem("This airport is not recorded at night: turn it on in the page Airports.", statusCode: 400),
                        _ => Results.Problem($"Ask for past days that are still kept, and {NightConsoleService.MaxFlightDays} days at most when the flights are read again.", statusCode: 400),
                    };
                }
                catch (CosmosException ex) when (NotReady(ex)) { return NotAllowed(); }
            })
            .WithName("AdminAskNightRun").RequireAuthorization(Policies.ManagePublicVnp).RequireRateLimiting(RateLimits.Expensive)
            .WithSummary("Compute past days again, with or without reading their flights again.");
    }

    /// <summary>What an administrator asks of the daily route check: these days judged again, with today's routes and corridor.</summary>
    public sealed record RouteCheckAsk(DateOnly From, DateOnly To);

    /// <summary>As many as are ever kept: those that are not are skipped.</summary>
    private const int MaxRouteCheckDays = 62;

    private static void MapRouteCheck(RouteGroupBuilder group)
    {
        group.MapGet("route-check", async (RouteCheckArchive archive, RouteCheckService checks, RouteCheckDailyState state, TrackHistoryService history, Airports airports, CancellationToken ct) =>
            {
                var airport = airports.Current;
                var routes  = await checks.RoutesAsync(airport, ct);
                var today   = TrackHistoryService.DateAt(airport, history.Now);
                var from    = KeptDays.First(today);
                var kept    = (await archive.ListAsync(from, ct)).ToDictionary(d => d.Date);
                var print   = routes is null ? null : archive.Fingerprint(routes);
                var days    = new List<object>();
                for (var date = today.AddDays(-1); date >= from; date = date.AddDays(-1))
                {
                    var d = kept.GetValueOrDefault($"{date:yyyy-MM-dd}");
                    days.Add(new
                    {
                        Date = date, Saved = await history.IsSavedAsync(airport, date, ct), Stored = d is not null, Current = d is not null && d.Fingerprint == print,
                        d?.ComputedAtUtc, d?.By, d?.Millis, d?.Flights, d?.Followed, d?.Deviated, d?.NotAssessable, d?.NoRoute, d?.Overflights, d?.Local, d?.Light,
                    });
                }
                return Results.Ok(new
                {
                    Airport = airport.Icao, airport.Timezone, RoutesLoaded = routes is not null, DepartureRoutes = routes?.Count(r => r.Kind == "SID") ?? 0, ApproachRoutes = routes?.Count(r => r.Kind == "APP") ?? 0,
                    Fingerprint = print, RouteCheckDailyState.EveryMinutes, RouteCheckDailyState.KeepDays, state.LastPassUtc, state.LastError, state.LastNote, state.LastStored, state.Running, Days = days,
                });
            })
            .WithName("AdminRouteCheckDays").WithSummary("The daily route check: each past day, whether it is judged and kept, with which rules, and what the last pass did.");

        group.MapPost("route-check", async (RouteCheckAsk ask, RouteCheckArchive archive, RouteCheckService checks, Airports airports, AdminGuard guard, ClaimsPrincipal user, CancellationToken ct) =>
            {
                if (ask.To < ask.From || ask.To.DayNumber - ask.From.DayNumber >= MaxRouteCheckDays) return Results.Problem($"Ask for {MaxRouteCheckDays} days at most.", statusCode: 400);
                if (await checks.RoutesAsync(airports.Current, ct) is null) return Results.Problem("No route is loaded for this airport.", statusCode: 404);
                var (done, skipped) = (new List<DateOnly>(), new List<DateOnly>());
                for (var date = ask.From; date <= ask.To; date = date.AddDays(1))
                    (await archive.StoreAsync(date, user.FindFirstValue("username") ?? "administrator", ct) is null ? skipped : done).Add(date);
                if (done.Count > 0) guard.Done("ComputeRouteCheck", "route-check", $"{ask.From:yyyy-MM-dd} to {ask.To:yyyy-MM-dd}: {done.Count} days judged again");
                return Results.Ok(new { Done = done, Skipped = skipped });
            })
            .WithName("AdminComputeRouteCheck").RequireRateLimiting(RateLimits.Expensive)
            .WithSummary("Judge past days again with today's routes and corridor, and replace what was kept. Days that are not past, or whose flights are not saved, are skipped.");
    }

    /// <summary>The container of the requests, or the right to write in it, is made by infra/tracks.bicep and infra/main.bicep.</summary>
    private static bool NotReady(CosmosException ex) => ex.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.NotFound;
    private static IResult NotAllowed() => Results.Problem("The site may not talk to the agent yet: the infrastructure has to be updated.", statusCode: 503);
}

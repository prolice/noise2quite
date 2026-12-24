using System.Net;
using System.Security.Claims;
using Microsoft.Azure.Cosmos;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;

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

        group.MapGet("", async (NightConsoleService nights, CancellationToken ct, int days = 30)
                => days is 7 or 14 or 30 ? Results.Ok(await nights.OverviewAsync(days, ct)) : Results.Problem("Ask for 7, 14 or 30 days.", statusCode: 400))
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

        group.MapPost("runs", async (NightAsk ask, NightConsoleService nights, AdminGuard guard, ClaimsPrincipal user, CancellationToken ct) =>
            {
                try
                {
                    var answer = await nights.AskAsync(ask, user.FindFirstValue("username"), ct);
                    if (answer == NightAnswer.Asked) guard.Done("AskNightRun", "agent", $"{ask.From:yyyy-MM-dd} to {ask.To:yyyy-MM-dd}, flights {ask.Flights}, only missing {ask.OnlyMissing}, station {ask.PointId ?? "all"}");
                    return answer switch
                    {
                        NightAnswer.Asked     => Results.Accepted(),
                        NightAnswer.Busy      => Results.Problem("A run is already in progress or waiting. Try again when it has ended.", statusCode: 409),
                        NightAnswer.NoStation => Results.NotFound(),
                        _ => Results.Problem($"Ask for past days that are still kept, and {NightConsoleService.MaxFlightDays} days at most when the flights are read again.", statusCode: 400),
                    };
                }
                catch (CosmosException ex) when (NotReady(ex)) { return NotAllowed(); }
            })
            .WithName("AdminAskNightRun").RequireAuthorization(Policies.ManagePublicVnp).RequireRateLimiting(RateLimits.Expensive)
            .WithSummary("Compute past days again, with or without reading their flights again.");
    }

    /// <summary>The container of the requests, or the right to write in it, is made by infra/tracks.bicep and infra/main.bicep.</summary>
    private static bool NotReady(CosmosException ex) => ex.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.NotFound;
    private static IResult NotAllowed() => Results.Problem("The site may not talk to the agent yet: the infrastructure has to be updated.", statusCode: 503);
}

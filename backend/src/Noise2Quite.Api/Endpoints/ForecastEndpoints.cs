using Microsoft.Extensions.Options;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Forecast;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Endpoints;

/// <summary>How busy each public station should be today and tomorrow, from Premium.</summary>
public static class ForecastEndpoints
{
    public static void MapForecastEndpoints(this WebApplication app)
        => app.MapGet("/api/forecast", async (ForecastArchive archive, IOptions<TrackHistoryOptions> options, CancellationToken ct) =>
                !options.Value.Enabled ? Results.Problem("The history is not configured on this server.", statusCode: 503)
                : await archive.LatestAsync(again: false, ct) is { } forecast ? Results.Ok(forecast)
                : Results.Problem("There are not enough past days yet for a forecast.", statusCode: 404))
            .WithTags("Forecast").WithName("GetNoiseForecast").RequireRateLimiting(RateLimits.Expensive).RequireAuthorization(Policies.ViewNoiseForecast)
            .WithSummary("Today and tomorrow by blocks of three hours at each public station, the last forecasts beside what was heard, and how often they were right.");
}

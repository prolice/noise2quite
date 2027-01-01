using System.Globalization;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Forecast;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Endpoints;

/// <summary>Settings of the noise forecast and of "Which aircraft was that?": seen and tried by every administrator, saved by who manages the public stations.</summary>
public static class FeatureSettingEndpoints
{
    /// <param name="Name">Of the setting whose values are tried.</param>
    public sealed record SweepAsk(ForecastSettings? Settings, string? Name);
    /// <param name="Station">A public one: an administrator tries nothing at the address of somebody.</param>
    /// <param name="At">Unix seconds.</param>
    public sealed record PlaceTrialAsk(PlaceSettings? Settings, string? Station, long At);

    /// <summary>One at a time: the server is small.</summary>
    private static readonly SemaphoreSlim PlaceTrials = new(1);

    public static void MapFeatureSettingEndpoints(this WebApplication app)
    {
        var admin = app.MapGroup("/api/admin").WithTags("Admin").RequireAuthorization(Policies.AdminPanel).RequireRateLimiting(RateLimits.Expensive)
            .AddEndpointFilter(async (context, next) =>
                await context.HttpContext.RequestServices.GetRequiredService<AdminGuard>().TokenIsCurrentAsync() ? await next(context) : Results.Unauthorized())
            .AddEndpointFilter(async (context, next) =>
                context.HttpContext.RequestServices.GetRequiredService<IOptions<TrackHistoryOptions>>().Value.Enabled
                    ? await next(context) : Results.Problem("The history is not configured on this server.", statusCode: 503));

        // ── Forecast ──────────────────────────────────────────────────────────
        MapSettings<ForecastSettings>(admin, "forecast", "SetForecastSettings", services => services.GetRequiredService<ForecastState>().Latest.Clear());

        admin.MapPost("forecast/trial", async (ForecastSettings tried, ForecastArchive archive, CancellationToken ct) =>
                SettingStore.Error(tried) is { } error ? Results.Problem(error, statusCode: 400)
                : await archive.TryAsync(tried, ct) is { } trial ? Results.Ok(trial) : NoPast())
            .WithName("AdminTryForecast").WithSummary("The past days forecast again with other settings, beside the present ones and what was heard. Nothing is saved.");

        admin.MapPost("forecast/sweep", async (SweepAsk ask, ForecastArchive archive, CancellationToken ct) =>
                SettingStore.Error(ask.Settings) is { } error ? Results.Problem(error, statusCode: 400)
                : ForecastSettings.Knobs.All(k => k.Name != ask.Name) ? Results.Problem("This setting does not exist.", statusCode: 400)
                : await archive.SweepAsync(ask.Settings!, ask.Name!, ct) is { } points ? Results.Ok(points) : NoPast())
            .WithName("AdminSweepForecast").WithSummary("The score for several values of one setting. Nothing is saved.");

        // ── Which aircraft was that? ──────────────────────────────────────────
        MapSettings<PlaceSettings>(admin, "which-aircraft", "SetWhichAircraftSettings", _ => { });

        admin.MapPost("which-aircraft/trial", async (
                PlaceTrialAsk ask, PlaceService places, SettingStore settings, PointsDataService points, TrackHistoryService history, Airports airports, CancellationToken ct) =>
            {
                if (SettingStore.Error(ask.Settings) is { } error) return Results.Problem(error, statusCode: 400);
                if (points.VisibleTo(null).FirstOrDefault(p => p.Id == ask.Station) is not { } station) return Results.NotFound();
                var airport = airports.Current;
                var today   = TrackHistoryService.DateAt(airport, history.Now);
                if (ask.At <= 0 || ask.At > history.Now.ToUnixTimeSeconds()) return Results.Problem("Ask for a day that is over and still kept.", statusCode: 400);
                var date    = TrackHistoryService.DateAt(airport, DateTimeOffset.FromUnixTimeSeconds(ask.At));
                if (date >= today || date < KeptDays.First(today)) return Results.Problem("Ask for a day that is over and still kept.", statusCode: 400);

                await PlaceTrials.WaitAsync(ct);
                try
                {
                    var (tried, used) = (ask.Settings!, await settings.GetAsync<PlaceSettings>(ct));
                    var (flights, _)  = await places.TrialDayAsync(airport, station, date, ct);
                    return Results.Ok(new
                    {
                        Before = await AnswerAsync(used), After = await AnswerAsync(tried), airport.Timezone,
                        // Every flight of the day that came within sight, for the drawing.
                        Day = flights.Where(f => f.Near.Side_m <= 12_000).Select(f => new { f.Kind, Side_m = Math.Round(f.Near.Side_m), Height_m = Math.Round(f.Near.Height_m), Before = used.Overhead(f.Near), After = tried.Overhead(f.Near) }),
                    });

                    async Task<object> AnswerAsync(PlaceSettings with)
                    {
                        var (from, to) = (ask.At - with.DefaultMinutes * 60L, ask.At + with.DefaultMinutes * 60L);
                        var evidence   = await places.TrialEvidenceAsync(airport, station, from, to, with, ct);
                        return new
                        {
                            FromUtc = from, ToUtc = to, Overhead = flights.Count(f => with.Overhead(f.Near)),
                            Aircraft = PlaceService.Rank(evidence, ask.At, from, to, with).Select(f => new
                            {
                                Id = $"{f.Flight.Track.StartUtc}_{f.Flight.Track.Icao24}", Name = f.Flight.Track.Callsign ?? f.Flight.Track.Registration ?? f.Flight.Track.Icao24, f.Flight.Track.AircraftType, f.Flight.Track.Kind,
                                Distance_m = Math.Round(f.Near.Distance_m), Side_m = Math.Round(f.Near.Side_m), Height_m = Math.Round(f.Near.Height_m), f.Heard?.Lmax_dB,
                                Utc = PlaceService.Unix(f.Heard?.LoudestUtc ?? f.Near.Utc), Weight = f.Weight is { } w ? Math.Round(w, 1) : (double?)null,
                            }),
                        };
                    }
                }
                finally { PlaceTrials.Release(); }
            })
            .WithName("AdminTryWhichAircraft").WithSummary("What a question at a public station would give with other settings, beside the present ones. Nothing is saved.");
    }

    private static void MapSettings<T>(RouteGroupBuilder admin, string path, string action, Action<IServiceProvider> changed) where T : class, IKnobs, new()
    {
        admin.MapGet($"{path}/settings", async (SettingStore settings, CancellationToken ct) => Results.Ok(new { Used = await settings.GetAsync<T>(ct), Defaults = new T(), T.Knobs }))
            .WithName($"Admin{action}Read").WithSummary("The settings in use, those by default, and what is accepted.");
        admin.MapPut($"{path}/settings", async (T value, SettingStore settings, AdminGuard guard, HttpContext http, CancellationToken ct) =>
            {
                if (SettingStore.Error(value) is { } error) return Results.Problem(error, statusCode: 400);
                await settings.SetAsync(value, ct);
                changed(http.RequestServices);
                guard.Done(action, path, string.Create(CultureInfo.InvariantCulture, $"{value}"));
                return Results.NoContent();
            })
            .WithName($"Admin{action}").RequireAuthorization(Policies.ManagePublicVnp).WithSummary("Use these settings from now on.");
    }

    private static IResult NoPast() => Results.Problem("There are not enough past days yet for a forecast.", statusCode: 404);
}

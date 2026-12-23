using System.Net;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>The footprint belongs to the aircraft the map shows, 100 s ago, not to its latest sample.</summary>
public sealed class FootprintDisplayTimeTests : IClassFixture<ApiFactory>
{
    private readonly ApiFactory _api;

    public FootprintDisplayTimeTests(ApiFactory api) => _api = api;

    /// <summary>On approach at 70 m/s and -3.5 m/s, then on the runway for the last minute.</summary>
    private static AircraftState Arriving(string icao24, double secondsAgo)
    {
        var ground = secondsAgo <= 60;
        var toGo   = Math.Max(0, secondsAgo - 60);
        return new AircraftState(icao24, null, null, 4.45, 50.46 + toGo * 70 / 111_195, ground ? null : 187 + 3.5 * toGo,
            ground ? 10 : 70, 180, ground, ground ? null : -3.5);
    }

    private async Task<HttpStatusCode> Ask(string icao24, Func<double, AircraftState> flight, int heardSince = 240)
    {
        var store = _api.Services.GetRequiredService<TrajectoryStoreService>();
        var now   = DateTime.UtcNow;
        for (var ago = heardSince; ago >= 0; ago -= 30) store.Ingest([flight(ago)], now.AddSeconds(-ago));
        return (await _api.CreateClient().GetAsync($"/api/traffic/{icao24}/footprint-profile?altFt=1000")).StatusCode;
    }

    [Fact]
    public async Task JustLanded_ButStillShownInTheAir_HasAFootprint()
        => Assert.Equal(HttpStatusCode.OK, await Ask("4ca001", ago => Arriving("4ca001", ago)));

    /// <summary>The map shows it at its first sample, before the 100 s are over.</summary>
    [Fact]
    public async Task HeardForLessThanTheDelay_HasAFootprint()
        => Assert.Equal(HttpStatusCode.OK, await Ask("4ca004", ago => Arriving("4ca004", ago + 90), heardSince: 30));

    [Fact]
    public async Task ShownOnTheGround_HasNone()
        => Assert.Equal(HttpStatusCode.UnprocessableEntity, await Ask("4ca002", ago => Arriving("4ca002", 0)));

    [Fact]
    public async Task Unknown_IsNotFound()
        => Assert.Equal(HttpStatusCode.NotFound,
            (await _api.CreateClient().GetAsync("/api/traffic/4ca003/footprint-profile")).StatusCode);
}

using Microsoft.Extensions.Configuration;
using System.Text;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>The usual route of a callsign is shown only when the aircraft flies it.</summary>
public class FlightRouteTests(ApiFactory api) : IClassFixture<ApiFactory>
{
    private static readonly DateTime T0 = new(2026, 1, 1, 12, 0, 0, DateTimeKind.Utc);
    private AirportsDatService Airports => api.Services.GetRequiredService<AirportsDatService>();

    private string? Leg(string route, params TrajectoryPoint[] track)
        => RouteCheck.Leg(route.Split('-').Select(Airports.FindByIcao).ToList(), track) is { } leg
            ? $"{leg.From.Icao}-{leg.To.Icao}" : null;

    private static TrajectoryPoint At(int seconds, double lat, double lon, double alt, double climb = 0, double? track = null, bool ground = false)
        => new(T0.AddSeconds(seconds), lat, lon, alt, 100, track, ground, false, climb);

    // Charleroi is at 50.46 N, 4.45 E and Brussels 50 km further north.
    private static readonly TrajectoryPoint OnRunway = At(0, 50.46, 4.45, 187, ground: true);
    private static readonly TrajectoryPoint Climb    = At(60, 50.45, 4.38, 600, climb: 12, track: 245);
    private static readonly TrajectoryPoint Descent  = At(60, 50.48, 4.60, 700, climb: -4, track: 245);

    [Fact]
    public void TakeOffFromCharleroi()
    {
        Leg("EBCI-LIRP", OnRunway, Climb).Should().Be("EBCI-LIRP");
        Leg("EBCI-LIRP", Climb).Should().Be("EBCI-LIRP");
        Leg("LIRP-EBCI", OnRunway, Climb).Should().BeNull("it leaves Charleroi");
        Leg("EBBR-LIRP", OnRunway, Climb).Should().BeNull("it does not come from Brussels");
    }

    [Fact]
    public void LandingAtCharleroi()
    {
        Leg("LIRP-EBCI", Descent).Should().Be("LIRP-EBCI");
        Leg("EBCI-LIRP", Descent).Should().BeNull();
        Leg("LIRP-EBBR", At(60, 50.47, 4.52, 400, climb: -4)).Should().BeNull("too low to reach Brussels");
    }

    [Fact]
    public void PreviousFlightOfTheAircraftIsIgnored()
        => Leg("EBCI-LIRP", At(-2400, 50.48, 4.60, 700, climb: -4), At(-1800, 50.46, 4.45, 187, ground: true), OnRunway, Climb)
            .Should().Be("EBCI-LIRP");

    [Fact]
    public void Overflight()
    {
        var south = At(0, 50.46, 4.45, 11000, track: 150);
        Leg("EHAM-LIRF", south).Should().Be("EHAM-LIRF");
        Leg("LIRF-EHAM", south).Should().BeNull("wrong way");
        Leg("EGLL-KJFK", south).Should().BeNull("far from the route");
        Leg("EHAM-LIRF-EHAM", south).Should().Be("EHAM-LIRF", "only the first part goes this way");
    }

    [Fact]
    public void NothingToCheckWith()
    {
        Leg("EBCI-LIRP").Should().BeNull("no track");
        Leg("EBCI-ZZZZ", Climb).Should().BeNull("unknown airport");
    }

    // ── Table ─────────────────────────────────────────────────────────────────

    [Fact]
    public void CallsignIsFoundExactly()
    {
        var table = new RouteTableService(Encoding.ASCII.GetBytes("AAA1,EBCI-LIRP\nAAA10,EBCI-LFPG-LFMN\nAAA1A,EGLL-KJFK\nZZZ9,LEMD-LPPT\n"));
        table.Find("AAA1").Should().Equal("EBCI", "LIRP");
        table.Find("aaa10 ").Should().Equal("EBCI", "LFPG", "LFMN");
        table.Find("AAA1A").Should().Equal("EGLL", "KJFK");
        table.Find("ZZZ9").Should().Equal("LEMD", "LPPT");
        foreach (var unknown in new[] { "", "A", "AAA", "AAA11", "ZZZ99", "BBB1" }) table.Find(unknown).Should().BeNull();
        new RouteTableService([]).Find("AAA1").Should().BeNull();
    }

    [Fact]
    public void ShippedTableIsComplete()
    {
        var table = api.Services.GetRequiredService<RouteTableService>();
        table.Find("BEL5MQ").Should().HaveCountGreaterThan(1);
        table.Find("RYR1055").Should().Equal("EBCI", "EPMO");
    }

    // ── Both sources ──────────────────────────────────────────────────────────

    [Fact]
    public async Task OpenSkyIsAskedOnlyWhenTheTrackDisagrees()
    {
        var web     = new FakeWeb(_ => FakeWeb.Json("""[{"icao24":"4ca24e","callsign":"RYR1055 ","estDepartureAirport":"LIRP","estArrivalAirport":"EBCI"}]"""));
        var openSky = ActivatorUtilities.CreateInstance<OpenSkyService>(api.Services, web);
        FlightRouteService With(bool live) => new(
            api.Services.GetRequiredService<RouteTableService>(), Airports,
            api.Services.GetRequiredService<TrajectoryStoreService>(),
            ActivatorUtilities.CreateInstance<OpenSkyFlightInfoService>(api.Services, openSky),
            new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Live:Enabled"] = live.ToString() }).Build());
        var service = With(live: true);

        // Live is off: nothing is asked to the live traffic sources, whoever calls the route.
        Assert.Null(await With(live: false).GetAsync("4ca999", "RYR1055"));
        Assert.Empty(web.Calls);

        void Fly(string icao24, double climb) => api.Services.GetRequiredService<TrajectoryStoreService>().Ingest(
            [new AircraftState(icao24, "RYR1055", null, 4.40, 50.45, 700, 90, 245, OnGround: false, VerticalRate: climb)], DateTime.UtcNow);
        Fly("4ca24e", 12);
        Fly("4ca24f", -4);

        var usual = await service.GetAsync("4ca24e", "RYR1055");
        usual!.DestinationAirport!.Icao.Should().Be("EPMO");
        web.Calls.Should().BeEmpty();

        var other = await service.GetAsync("4ca24f", "RYR1055");
        other!.Provider.Should().Be("OpenSky");
        other.DestinationAirport!.Icao.Should().Be("EBCI");
        web.Calls.Should().ContainSingle();
    }
}

using System.Net;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>After an airport switch, nothing stays tied to Charleroi.</summary>
public class ActiveAirportTests
{
    private readonly PointsDataService    _points;
    private readonly AirportSwitchService _airports;
    private readonly FakeWeather          _weather = new();
    private readonly MetarService         _metar;

    public ActiveAirportTests()
    {
        var resolver = new ResourcePathResolver(new Env());
        var opts     = Options.Create(new TrafficPollerOptions
        {
            // Radii that do depend on the distance, unlike the default ones.
            AirportReference = new() { MinRadiusKm = 2, MaxRadiusKm = 8, NearThresholdKm = 1, FarThresholdKm = 20, ConeHalfAngleDeg = 40 },
        });
        _points   = new(NullLogger<PointsDataService>.Instance, opts, resolver);
        _airports = new(new(NullLogger<AirportsDatService>.Instance, resolver), _points,
                        new(NullLogger<NoiseHistoryService>.Instance), NullLogger<AirportSwitchService>.Instance, resolver);
        _metar    = new(_weather, Options.Create(new MetarOptions()), _airports,
                        NullLogger<MetarService>.Instance);
    }

    [Fact]
    public void InfluenceRadius_FollowsTheActiveAirport()
    {
        _airports.Switch("LFPG", 50);
        var airport = _airports.Current;
        Assert.Equal(8, _points.ConeOf(Point(airport.Lat, airport.Lon)).Length_km);
        Assert.Equal(2, _points.ConeOf(Point(50.4592, 4.4525)).Length_km);
    }

    [Fact]
    public void ListeningCone_IsTheOneOfThePointOrTheDefault_EvenAfterASwitch()
    {
        Assert.Equal(40, _points.ConeOf(Point(50, 4)).HalfAngle_deg);
        _airports.Switch("LFPG", 50);
        Assert.Equal(40, _points.ConeOf(Point(50, 4)).HalfAngle_deg);
        Assert.Equal(new ListeningCone(75, 12),
            _points.ConeOf(Point(50, 4) with { ConeHalfAngleDeg = 75, InfluenceRadiusKm = 12 }));
    }

    [Fact]
    public async Task Metar_IsTheOneOfTheActiveAirport()
    {
        await _metar.RefreshAsync();
        Assert.Equal("EBCI", _metar.Current!.IcaoId);

        _airports.Switch("LFPG", 50);
        Assert.Null(_metar.Current);                                       // not the weather of Charleroi
        Assert.Null(_metar.CurrentMeteo.Qnh_hPa);
        Assert.Same(AirAbsorption.Standard, _metar.CurrentMeteo.Air);

        await _metar.RefreshAsync();
        Assert.Equal("LFPG", _metar.Current!.IcaoId);
        Assert.Equal(1012, _metar.CurrentMeteo.Qnh_hPa);
        Assert.Equal(["EBCI", "LFPG"], _weather.Asked);
    }

    private static VirtualNoisePoint Point(double lat, double lon) => new("P", "P", lat, lon, Enabled: true);

    private sealed class FakeWeather : HttpMessageHandler, IHttpClientFactory
    {
        public List<string> Asked { get; } = [];

        public HttpClient CreateClient(string name) => new(this, disposeHandler: false);

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var icao = System.Web.HttpUtility.ParseQueryString(request.RequestUri!.Query)["ids"]!;
            Asked.Add(icao);
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent($$"""[{"icaoId":"{{icao}}","temp":6,"dewp":4,"altim":1012,"wdir":"VRB","wspd":3}]""",
                    System.Text.Encoding.UTF8, "application/json"),
            });
        }
    }

    private sealed class Env : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = "Test";
        public string ApplicationName { get; set; } = "Test";
        public string ContentRootPath { get; set; } = AppContext.BaseDirectory;
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }
}

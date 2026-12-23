using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// A station can be close to another airport than the one shown. Brussels (56 m) is 131 m lower than
/// Charleroi (187 m): aircraft landing there were taken to be under the ground, and not heard.
/// </summary>
public sealed class StationNearAnotherAirportTests
{
    private static readonly DateTime T0 = new(2026, 12, 23, 16, 31, 42, DateTimeKind.Utc);

    private static readonly ResourcePathResolver Files = new(new Env());

    private readonly AirportsDatService          _allAirports = new(NullLogger<AirportsDatService>.Instance, Files);
    private readonly VirtualNoiseComputerService _computer;

    public StationNearAnotherAirportTests()
    {
        var points   = new PointsDataService(NullLogger<PointsDataService>.Instance, Options.Create(new TrafficPollerOptions()), Files);
        var airports = new AirportSwitchService(_allAirports, points,
            new(NullLogger<NoiseHistoryService>.Instance), NullLogger<AirportSwitchService>.Instance, Files);
        airports.Current.Icao.Should().Be("EBCI");

        // Read, never written: the file of the application is shared by all the tests.
        var file = Path.GetTempFileName();
        File.WriteAllText(file, JsonSerializer.Serialize(new VirtualNoisePoint[]
        {
            new("RWY25", "RWY25", 50.899677, 4.527912, true, InfluenceRadiusKm: 6, ConeHalfAngleDeg: 80),
            new("Jumet", "Jumet", 50.447881, 4.415839, true, InfluenceRadiusKm: 6, ConeHalfAngleDeg: 80),
        }));
        points.LoadFromFile(file, airports.Current.Lat, airports.Current.Lon).Should().Be(2);
        File.Delete(file);

        _computer = new(points, new(NullLogger<NoiseDataService>.Instance, Files),
            new(Files, NullLogger<AircraftRegistryService>.Instance),
            new(new FakeWeb(_ => new(System.Net.HttpStatusCode.NotFound)), Options.Create(new MetarOptions()), airports, NullLogger<MetarService>.Instance),
            airports, _allAirports, NullLogger<VirtualNoiseComputerService>.Instance);
    }

    /// <summary>BEL3HE, an A320neo, 32 m above the ground and 62 m away from the station.</summary>
    private static AircraftState Bel3he(double east_m) =>
        new("44cc41", "BEL3HE", null, 4.5287 + east_m / 70_130, 50.9001, 88, 62, 246, OnGround: false, VerticalRate: -3.3);

    [Fact]
    public void AnArrivalAtBrusselsIsHeardWhileCharleroiIsShown()
    {
        var frame = _computer.Compute([(T0, [Bel3he(0)])])[0];

        var station = frame.Items.Single(i => i.PointId == "RWY25");
        station.HasData.Should().BeTrue();
        station.LpTotal_dB.Should().BeInRange(75, 95);   // certified: about 80 dB(A) at 120 m
        frame.Items.Where(i => i.PointId != "RWY25").Should().OnlyContain(i => !i.HasData);
    }

    [Theory]
    [InlineData(50.899677, 4.527912, 56)]    // the station
    [InlineData(50.447881, 4.415839, 187)]   // Jumet
    public void TheGroundIsThatOfTheNearestAirport(double lat, double lon, double expected)
        => _allAirports.NearestElevation_m(lat, lon).Should().BeApproximately(expected, 1);

    private sealed class Env : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = "Test";
        public string ApplicationName { get; set; } = "Test";
        public string ContentRootPath { get; set; } = AppContext.BaseDirectory;
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }
}

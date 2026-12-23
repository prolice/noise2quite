using FluentAssertions;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Endpoints;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Tests;

/// <summary>Which aircraft a station listens to.</summary>
public class ListeningConeTests
{
    private const double Mic_m = 4;

    /// <summary>The real computation, for an aircraft that does not move.</summary>
    private static bool Hears(ListeningCone cone, double horizontal_m, double height_m)
    {
        var detail = AircraftNoiseModel.ComputeAircraftNoiseWithDetail(
            new Vec3(horizontal_m, 0, height_m), new Vec3(0, 0, 0), new Vec3(0, 0, Mic_m),
            new AircraftAcousticParameters { AircraftId = "test", Lw_dB = 80 }, AirAbsorption.Standard);
        return cone.MayHear(horizontal_m, height_m) && cone.Hears(detail.Elevation_deg, detail.Distance_m);
    }

    [Theory]
    [InlineData(60, 1000, 1700, true)]    // 30.4° above the horizon
    [InlineData(60, 1000, 1760, false)]   // 29.5°
    [InlineData(60,  300,  500, true)]    // the cone is narrower lower down
    [InlineData(60,  300,  600, false)]
    [InlineData(75, 1000, 3650, true)]    // 15.3°
    [InlineData(75, 1000, 3800, false)]
    [InlineData(90,   10, 4900, true)]    // the whole sky: only the length counts
    public void AnAircraftCounts_WhenItIsInsideTheCone(double halfAngle, double height_m, double horizontal_m, bool heard)
        => Hears(new(halfAngle, 5), horizontal_m, height_m).Should().Be(heard);

    [Fact]
    public void TheConeHasALengthAndACeiling()
    {
        Hears(new(60, 5), 0, 4_900).Should().BeTrue();
        Hears(new(60, 5), 0, 5_100).Should().BeFalse();
        Hears(new(60, 20), 0, 14_900).Should().BeTrue();
        Hears(new(60, 20), 0, 15_100).Should().BeFalse();
    }

    /// <summary>What counts is where the sound comes from, not where the aircraft is by then.</summary>
    [Fact]
    public void AFastAircraft_IsHeardWhereItWas()
    {
        AircraftNoiseModel.PropagationDetail At(double y) => AircraftNoiseModel.ComputeAircraftNoiseWithDetail(
            new Vec3(0, y, 1000), new Vec3(0, 200, 0), new Vec3(0, 0, Mic_m),
            new AircraftAcousticParameters { AircraftId = "test", Lw_dB = 80 }, AirAbsorption.Standard);
        var cone = new ListeningCone(60, 5);

        bool Heard(double y) => cone.Hears(At(y).Elevation_deg, At(y).Distance_m);
        Heard(-1500).Should().BeFalse();   // already inside, but its sound is not
        Heard( 2500).Should().BeTrue();    // already gone, but still heard
        foreach (var y in Enumerable.Range(-60, 121).Select(i => i * 100.0).Where(Heard))
            cone.MayHear(Math.Abs(y), 1000).Should().BeTrue();
    }

    [Theory]
    [InlineData(0, 0, true)]      // the defaults
    [InlineData(60, 5, true)]
    [InlineData(90, 50, true)]
    [InlineData(4, 5, false)]
    [InlineData(91, 5, false)]
    [InlineData(-60, 5, false)]
    [InlineData(60, -1, false)]
    [InlineData(60, 51, false)]
    public void AConeThatMakesNoSense_IsRefused(double halfAngle, double length_km, bool accepted)
        => (PointsEndpoints.ConeError(new("p", "P", 50, 4, true, length_km, halfAngle)) is null).Should().Be(accepted);
}

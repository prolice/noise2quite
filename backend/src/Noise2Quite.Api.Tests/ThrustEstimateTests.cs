using Noise2Quite.Acoustics;

namespace Noise2Quite.Api.Tests;

/// <summary>Thrust from the track, against the 737-800 of Directive (EU) 2015/996.</summary>
public class ThrustEstimateTests
{
    private const double MaxThrust_lb = 26_300;

    [Theory]
    // Eq. B-12 by hand, for 131 670 lb: 0.9 × the maximum landing weight.
    [InlineData(93,  0,    1830, 6_570)]   // level, 5° of flaps
    [InlineData(118, 0,    1830, 5_090)]   // level, clean
    [InlineData(72,  -3.8, 330,  4_610)]   // on a 3° slope, fully configured
    public void Share_IsTheOneOfTheForceBalance(double speed, double verticalRate, double height, double thrust_lb)
        => Assert.Equal(thrust_lb / MaxThrust_lb, ThrustEstimate.Share(speed, verticalRate, height), 0.01);

    [Theory]
    // Table I-9, CF567B, LAmax at 6 300 ft, relative to the approach thrust (4 208 lb: 53.5 dB(A)).
    [InlineData(7_000,  1.7)]
    [InlineData(10_000, 3.8)]
    [InlineData(13_000, 7.2)]
    [InlineData(16_000, 10.0)]
    [InlineData(19_000, 12.6)]
    public void Gain_IsCloseToTheTablesOfTheDirective(double thrust_lb, double expected)
        => Assert.Equal(expected, ThrustEstimate.Gain_dB(thrust_lb / MaxThrust_lb), 2.0);

    [Fact]
    public void Gain_NeverFallsBelowTheApproachLevel()
    {
        Assert.Equal(0, ThrustEstimate.Share(118, -12, 2000));
        Assert.Equal(0, ThrustEstimate.Gain_dB(0));
        for (var share = 0.0; share < 1.2; share += 0.01)
            Assert.InRange(ThrustEstimate.Gain_dB(share + 0.01) - ThrustEstimate.Gain_dB(share), 0, 0.3);
    }

    private static double Source(double speed, double? verticalRate, double height, bool propeller = false)
        => AircraftAcousticCalibrator.SelectAndBuild(
            AircraftAcousticCalibrator.FromReference(new AircraftNoiseReference
            {
                AircraftType = "X", TakeOff_EPNdB = 85.1, Sideline_EPNdB = 93.7, Approach_EPNdB = 96.3, MaxMtow_Tons = 79,
                IsPropeller = propeller,
            }),
            new AircraftSnapshotState { Alt_m = height, GroundSpeed_mps = speed, VerticalRate_mps = verticalRate }, "X").Lw_dB;

    [Fact]
    public void LevelFlight_IsLouderThanADescent_AndQuieterThanAClimb()
    {
        Assert.InRange(Source(90, 0, 900) - Source(90, -5, 900), 0.5, 2.5);
        Assert.True(Source(90, 0, 900) < Source(90, 8, 900) - 5);
    }

    [Fact]
    public void Approach_KeepsItsCertifiedLevel()
        => Assert.Equal(Source(0, -3.8, 300), Source(72, -3.8, 300), 0.3);

    [Fact]
    public void PropellersAndUnknownSpeed_KeepTheApproachLevel()
    {
        Assert.Equal(Source(0, -3.8, 900), Source(0, 0, 900), 6);
        Assert.Equal(Source(80, -3.8, 900, propeller: true), Source(80, 0, 900, propeller: true), 6);
    }

    [Fact]
    public void AtAnyHeight_LevelFlightStaysBelowDeparture()
    {
        for (var height = 0; height <= 12_000; height += 500)
            Assert.True(Source(230, 0, height) <= Source(230, 10, height));
    }
}

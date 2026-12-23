using Microsoft.Extensions.Logging.Abstractions;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// Reference cases for the source model, using the 737-800 averages of noise_raw.csv.
/// They pin physical facts, not implementation details: at equal distance a full-power
/// departure is louder than an arrival, and the certification geometry gives back the
/// certified level. Heights are above ground.
/// </summary>
public class AcousticReferenceTests
{
    private const double Lat = 50.46, Lon = 4.45;
    private const double MetresPerDegLat = 6_371_000.0 * Math.PI / 180.0;

    private static readonly AircraftAcousticParametersV2 B738 =
        AircraftAcousticCalibrator.FromReference(new AircraftNoiseReference
        {
            AircraftType   = "737-800",
            TakeOff_EPNdB  = 85.1,
            Sideline_EPNdB = 93.7,
            Approach_EPNdB = 96.3,
            MaxMtow_Tons   = 79.0,
        });

    /// <summary>Level at a receiver for an aircraft flying north, offset in metres from it.</summary>
    private static double Lp(double height, double? verticalRate, double east = 0, double north = 0)
    {
        var snapshot = new AircraftSnapshotState
        {
            LatDeg           = Lat + north / MetresPerDegLat,
            LonDeg           = Lon + east / (MetresPerDegLat * Math.Cos(Lat * Math.PI / 180.0)),
            Alt_m            = height,
            Track_deg        = 0,
            GroundSpeed_mps  = 75,
            VerticalRate_mps = verticalRate,
        };
        var source   = AircraftAcousticCalibrator.SelectAndBuild(B738, snapshot, "B738");
        var receiver = new Receiver { Id = "R", LatDeg = Lat, LonDeg = Lon, Height_m = 1.2 };
        return AircraftNoiseModel.ComputeVirtualNoiseSnapshot(source, snapshot, receiver).Lp_dB;
    }

    [Theory]
    [InlineData(150, 0)]     // overhead
    [InlineData(300, 0)]
    [InlineData(300, 450)]   // to the side
    [InlineData(100, 1000)]
    public void Departure_IsLouderThanArrival_AtEqualDistance(double height, double east)
    {
        var difference = Lp(height, verticalRate: 10, east) - Lp(height, verticalRate: -3.5, east);

        // Certified levels brought back to the same distance differ by 11.5 dB: 8.9 dB from the
        // spreading of the sound, 2.6 dB from the air between 120 m and 450 m.
        Assert.InRange(difference, 10.0, 13.0);
    }

    [Fact]
    public void ApproachCertificationPoint_GivesBackCertifiedLevel()
    {
        // Annex 16: the aircraft passes 120 m above the microphone.
        var expected = 96.3 + AircraftAcousticCalibrator.EpndbToLpPeak_Offset;
        Assert.Equal(expected, Lp(120, verticalRate: -3.5), tolerance: 1.5);
    }

    [Fact]
    public void LateralCertificationDistance_GivesBackCertifiedLevel()
    {
        // Full power, 450 m away and well above the horizon. The certified lateral level is
        // the loudest of the climb, so it is not the one of an aircraft near the ground.
        var expected = 93.7 + AircraftAcousticCalibrator.EpndbToLpPeak_Offset;
        Assert.Equal(expected, Lp(290, verticalRate: 10, east: 344), tolerance: 1.0);
    }

    [Theory]
    // ECAC Doc 29, 4th ed., vol. 2, eq. 4-18 and 4-19, by hand.
    [InlineData(5000, 0,     10.86)]
    [InlineData(5000, 5,     5.80)]
    [InlineData(5000, 20,    1.25)]
    [InlineData(300,  0,     6.63)]
    [InlineData(300,  60,    0.0)]
    [InlineData(0,    90,    0.0)]
    public void GroundEffect_IsTheLateralAttenuationOfDoc29(double horizontal, double elevation, double expected)
        => Assert.Equal(expected, AircraftNoiseModel.LateralAttenuation_dB(
            horizontal, elevation >= 90 ? 300 : horizontal * Math.Tan(elevation * Math.PI / 180)), 1);

    [Fact]
    public void Flyover_PeakStaysCloseToOverheadLevel()
    {
        // Certified levels are peak levels: directivity must not create a much louder
        // moment before or after the overhead pass.
        var overhead = Lp(300, verticalRate: 10);
        var peak     = Enumerable.Range(-40, 81).Max(i => Lp(300, verticalRate: 10, north: i * 50));
        Assert.InRange(peak - overhead, 0.0, 2.0);
    }

    [Fact]
    public void Climb_SourceLevelHasNoJump()
    {
        var levels = Enumerable.Range(10, 191).Select(i => Lp(i * 10, verticalRate: 10)).ToList();
        for (var i = 1; i < levels.Count; i++)
            Assert.InRange(levels[i], levels[i - 1] - 2.0, levels[i - 1]);
    }

    [Theory]
    [InlineData(150)]
    [InlineData(600)]
    [InlineData(1500)]
    public void LevellingOffOrClimbing_SourceLevelHasNoJump(double height)
    {
        var levels = Enumerable.Range(-50, 151).Select(i => Lp(height, verticalRate: i * 0.1)).ToList();
        for (var i = 1; i < levels.Count; i++)
            Assert.InRange(Math.Abs(levels[i] - levels[i - 1]), 0, 0.7);   // per 0.1 m/s
    }

    [Theory]
    [InlineData(10)]
    [InlineData(-3.5)]
    public void CrossingAnyHeight_SourceLevelHasNoJump(double verticalRate)
    {
        // The source alone: levels at a fixed distance, from the ground to 3 000 m.
        double Source(double height) => AircraftAcousticCalibrator.SelectAndBuild(
            B738, new AircraftSnapshotState { Alt_m = height, VerticalRate_mps = verticalRate }, "B738").Lw_dB;
        for (var h = 10; h <= 3000; h += 10)
            Assert.InRange(Math.Abs(Source(h) - Source(h - 10)), 0, 0.5);
    }

    [Fact]
    public void UnknownVerticalRate_FallsBetweenArrivalAndDeparture()
    {
        Assert.InRange(Lp(300, verticalRate: null), Lp(300, verticalRate: -3.5), Lp(300, verticalRate: 10));
    }

    [Theory]
    // ECAC Doc 29, 5th ed., vol. 2, eq. 4-24a and 4-25. Angles from the tail.
    [InlineData(180, 500,  0.0)]
    [InlineData(89,  500,  -0.3)]   // no step abeam
    [InlineData(60,  500,  0.9)]    // loudest 120° from the nose
    [InlineData(0,   500,  -13.5)]
    [InlineData(0,   1524, -6.7)]   // half as much at twice 762 m
    public void RollDirectivity_IsTheOneOfDoc29(double degreesFromTail, double distance, double expected)
        => Assert.Equal(expected, AircraftNoiseModel.RollDirectivity_dB(degreesFromTail * Math.PI / 180, distance), 0.15);

    [Fact]
    public void InFlight_AheadAndBehindAreEquallyLoud()
        => Assert.Equal(Lp(600, verticalRate: 0, north: 1800), Lp(600, verticalRate: 0, north: -1800), 6);

    [Theory]
    [InlineData(1500)]    // the station is behind
    [InlineData(-1500)]   // ahead
    public void LiftingOff_LevelHasNoJump(double north)
    {
        double At(double height, bool rolling)
        {
            var state = new AircraftSnapshotState
            {
                LatDeg = Lat + north / MetresPerDegLat, LonDeg = Lon, Alt_m = height, GroundSpeed_mps = 80,
                VerticalRate_mps = rolling ? null : 10, TakeoffRoll = rolling,
            };
            var receiver = new Receiver { Id = "R", LatDeg = Lat, LonDeg = Lon, Height_m = 1.2 };
            return AircraftNoiseModel.ComputeVirtualNoiseSnapshot(
                AircraftAcousticCalibrator.SelectAndBuild(B738, state, "B738"), state, receiver).Lp_dB;
        }
        var previous = At(10, rolling: true);
        for (var h = 10; h <= 400; h += 10)
        {
            var level = At(h, rolling: false);
            Assert.InRange(Math.Abs(level - previous), 0, 1.5);
            previous = level;
        }
    }

    [Theory]
    [InlineData(487.0, null,    300.0)]  // 300 m above EBCI (187 m)
    [InlineData(487.0, 1023.25, 383.2)]  // high pressure: the aircraft is higher than it reports
    [InlineData(487.0, 1003.25, 216.8)]
    [InlineData(150.0, null,    10.0)]   // never below ground
    public void Height_IsAboveGround(double baro, double? qnh, double expected)
        => Assert.Equal(expected, AircraftHeight.AboveGround_m(
            baro + AircraftHeight.PressureCorrection_m(qnh), groundElevation_m: 187), 1);

    [Fact]
    public void Footprint_DoesNotCorrectPressureASecondTime()
    {
        // The caller passes a corrected height; QNH must not move it again.
        var source  = new AircraftAcousticParameters { Lw_dB = 70, ReferenceDistance_m = 450, ComputationMode = NoiseComputationMode.CalibratedEpnDbMode };
        var service = new FootprintProfileService(NullLogger<FootprintProfileService>.Instance);
        var profile = service.GetOrCompute(source, 3000, new Meteo { Qnh_hPa = 983.25 });
        Assert.Equal(3000, profile.ProfileAltitudeFt);
    }

    [Fact]
    public void Motion_ComesFromTheDisplayedTrack()
    {
        var t  = new DateTime(2026, 1, 1, 12, 0, 0, DateTimeKind.Utc);
        InterpolatedPoint At(int s, double north, double? alt) => new(
            t.AddSeconds(s), Lat + north / MetresPerDegLat, Lon, alt, 0, TrackQuality.Good);
        InterpolatedPoint before = At(-4, -320, 460), now = At(0, 0, 500), after = At(4, 320, 548);

        var next = Tier2SmoothCacheService.Motion(now, after, [before, now]);
        Assert.Equal(80, next.Speed!.Value, 0);
        Assert.Equal(12, next.VerticalRate!.Value, 6);

        // Without a next point, the previous one is used.
        Assert.Equal(10, Tier2SmoothCacheService.Motion(now, null, [before, now]).VerticalRate!.Value, 6);

        // Nothing to compare with: unknown, not zero.
        Assert.Null(Tier2SmoothCacheService.Motion(now, null, [now]).VerticalRate);
        Assert.Null(Tier2SmoothCacheService.Motion(now, At(4, 320, null), []).VerticalRate);
    }

    [Theory]
    [InlineData("L2J", 92.6)]
    [InlineData("L4J", 96.0)]
    [InlineData("L2T", 86.0)]
    [InlineData("H1T", 86.0)]
    [InlineData("L1P", 72.0)]
    [InlineData(null,  92.6)]
    [InlineData("?",   92.6)]
    public void UnknownType_UsesTheLevelsOfItsClass(string? icaoClass, double sideline)
        => Assert.Equal(sideline, FallbackNoiseReference.For(icaoClass).Sideline_EPNdB);
}

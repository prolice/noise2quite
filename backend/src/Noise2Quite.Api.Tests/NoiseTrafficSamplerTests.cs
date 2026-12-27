using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// A 737-800 departure and arrival described second by second, seen only through one
/// sample every 30 s. The noise at a station must not depend on when the samples fall.
/// </summary>
public class NoiseTrafficSamplerTests
{
    private const double Lat = 50.46, Lon = 4.45, Elevation = 187;
    private const double MetresPerDegLat = 6_371_000.0 * Math.PI / 180.0;
    private const double Acceleration = 2.0, LiftOffSpeed = 76, Climb = 12;
    private const double LiftOffTime = LiftOffSpeed / Acceleration;                    // 38 s
    private const double RollLength  = LiftOffSpeed * LiftOffSpeed / 2 / Acceleration; // 1 444 m

    private static readonly DateTime T0 = new(2026, 1, 1, 12, 0, 0, DateTimeKind.Utc);
    private static readonly TrajectoryInterpolationService Interpolator = new();

    private static readonly AircraftAcousticParametersV2 B738 =
        AircraftAcousticCalibrator.FromReference(new AircraftNoiseReference
        {
            AircraftType = "737-800", TakeOff_EPNdB = 85.1, Sideline_EPNdB = 93.7, Approach_EPNdB = 96.3, MaxMtow_Tons = 79,
        });

    private static double Height(double altitude) => AircraftHeight.AboveGround_m(altitude, Elevation);

    private static TrajectoryPoint Point(double s, double north, double height, double speed, double vz, bool ground) =>
        new(T0.AddSeconds(s), Lat + north / MetresPerDegLat, Lon, ground ? null : Elevation + height,
            speed, 0, ground, IsOutlier: false, VerticalRateMs: ground ? null : vz);

    /// <summary>Brakes released at 0 s; before that the aircraft waits at the threshold.</summary>
    private static TrajectoryPoint Departing(double s)
    {
        if (s <= 0) return Point(s, 0, 0, 0, 0, ground: true);
        if (s < LiftOffTime) return Point(s, Acceleration * s * s / 2, 0, Acceleration * s, 0, ground: true);
        var air = s - LiftOffTime;
        return Point(s, RollLength + LiftOffSpeed * air, Climb * air, LiftOffSpeed, Climb, ground: false);
    }

    /// <summary>Touches down at 0 s at the threshold, then brakes.</summary>
    private static TrajectoryPoint Landing(double s)
    {
        if (s < 0) return Point(s, 70 * s, -3.7 * s, 70, -3.7, ground: false);
        var speed = Math.Max(8, 70 - 2 * s);
        return Point(s, (70 + speed) / 2 * s, 0, speed, 0, ground: true);
    }

    private static List<TrajectoryPoint> SpeedingUp(double every, double rate, int count = 40)
        => [.. Enumerable.Range(0, count).Select(n => n * every).Select(s => Point(s, 80 * s, 500, Math.Round((80 + rate * s) / 0.514444) * 0.514444, 5, ground: false))];

    [Theory]
    [InlineData(2)]
    [InlineData(5)]
    [InlineData(30)]   // live samples: only the two around
    public void Acceleration_ComesFromTheSpeedsAround(double every)
    {
        var points = SpeedingUp(every, 0.6);
        Assert.Equal(0.6, NoiseTrafficSampler.Acceleration_mps2(points, 10, T0.AddSeconds(10 * every + 1))!.Value, 0.08);
        Assert.Equal(0.6, At(points, 10 * every + 1)!.Acceleration!.Value, 0.08);
    }

    [Fact]
    public void Acceleration_IgnoresTheRunwayAndTheGaps()
    {
        // Braking on the runway says nothing of the air.
        List<TrajectoryPoint> landing = [Point(0, 0, 30, 70, -3, false), Point(3, 210, 20, 70, -3, false), Point(6, 420, 10, 70, -3, false), Point(9, 600, 0, 50, 0, true)];
        Assert.Equal(0, NoiseTrafficSampler.Acceleration_mps2(landing, 2, T0.AddSeconds(7))!.Value, 1e-9);
        List<TrajectoryPoint> cut = [Point(0, 0, 500, 80, 5, false), Point(400, 0, 500, 200, 5, false)];
        Assert.Null(NoiseTrafficSampler.Acceleration_mps2(cut, 0, T0.AddSeconds(5)));
        Assert.Null(NoiseTrafficSampler.Acceleration_mps2([Point(0, 0, 500, 80, 5, false)], 0, T0));
        Assert.Equal(2, NoiseTrafficSampler.Acceleration_mps2([Point(0, 0, 500, 80, 5, false), Point(2, 0, 500, 200, 5, false)], 0, T0)!.Value);
    }

    private static List<TrajectoryPoint> Samples(Func<double, TrajectoryPoint> flight, double offset)
        => Enumerable.Range(-4, 10).Select(i => flight(offset + 30 * i)).ToList();

    private static AircraftState? At(IReadOnlyList<TrajectoryPoint> samples, double s)
        => NoiseTrafficSampler.StateAt("abc", samples, T0.AddSeconds(s), Interpolator, Height);

    private static double Lp(double lat, double lon, double height, double speed, double? vz, bool roll, double north, double east)
    {
        var state = new AircraftSnapshotState
        {
            LatDeg = lat, LonDeg = lon, Alt_m = height, Track_deg = 0,
            GroundSpeed_mps = speed, VerticalRate_mps = vz, TakeoffRoll = roll,
        };
        var station = new Receiver
        {
            Id = "R", Height_m = 4, LatDeg = Lat + north / MetresPerDegLat,
            LonDeg = Lon + east / (MetresPerDegLat * Math.Cos(Lat * Math.PI / 180)),
        };
        return AircraftNoiseModel.ComputeVirtualNoiseSnapshot(
            AircraftAcousticCalibrator.SelectAndBuild(B738, state, "B738"), state, station).Lp_dB;
    }

    private static (double Max, double Exposure) Event(Func<int, double?> level)
    {
        var levels = Enumerable.Range(-60, 180).Select(level).OfType<double>().ToList();
        return (levels.Max(), 10 * Math.Log10(levels.Sum(l => Math.Pow(10, l / 10))));
    }

    [Theory]
    [InlineData(700,  500)]   // beside the runway: the roll dominates
    [InlineData(3000, 200)]   // under the initial climb
    [InlineData(5000, 0)]
    public void DepartureNoise_DoesNotDependOnSampleTiming(double north, double east)
    {
        var truth = Event(s =>
        {
            var p = Departing(s);
            var roll = p.OnGround && p.SpeedMs >= NoiseTrafficSampler.MinRollSpeed_mps;
            return p.OnGround && !roll ? null
                : Lp(p.Lat, p.Lon, roll ? AircraftHeight.Min_m : Height(p.AltM!.Value), p.SpeedMs!.Value, p.VerticalRateMs, roll, north, east);
        });

        for (var offset = 0; offset < 30; offset++)
        {
            var samples = Samples(Departing, offset);
            var seen = Event(s => At(samples, s) is { } a
                ? Lp(a.Latitude!.Value, a.Longitude!.Value, a.TakeoffRoll ? AircraftHeight.Min_m : Height(a.BaroAltitude!.Value),
                     a.Velocity!.Value, a.VerticalRate, a.TakeoffRoll, north, east)
                : null);

            Assert.InRange(seen.Max,      truth.Max - 2,      truth.Max + 2);
            Assert.InRange(seen.Exposure, truth.Exposure - 2, truth.Exposure + 2);
        }
    }

    [Fact]
    public void TakeoffRoll_IsLouderThanNothing_AndUsesFullPower()
    {
        var a = At(Samples(Departing, offset: 5), s: 30)!;   // samples at 5 s and 35 s, both on the ground
        Assert.True(a.TakeoffRoll);
        Assert.Equal(FlightPhase.Departure, PhaseSelector.SelectPhase(new AircraftSnapshotState { TakeoffRoll = true }));
    }

    [Fact]
    public void LandingRoll_IsNotATakeoff()
    {
        for (var offset = 0; offset < 30; offset++)
        {
            var samples = Samples(Landing, offset);
            for (var s = -60; s < 90; s++)
            {
                var a = At(samples, s);
                Assert.False(a?.TakeoffRoll ?? false);
                if (s > 2) Assert.Null(a);        // on the ground
                if (s < -2) Assert.NotNull(a);    // still flying
            }
        }
    }

    [Fact]
    public void Taxiing_MakesNoNoise()
    {
        var samples = Enumerable.Range(0, 5).Select(i => Point(30 * i, 200 * i, 0, 5 + i, 0, ground: true)).ToList();
        Assert.All(Enumerable.Range(0, 120), s => Assert.Null(At(samples, s)));
    }

    [Fact]
    public void LostAircraft_IsNotCarriedOnForever()
    {
        var samples = new[] { Departing(60), Departing(90) };
        Assert.NotNull(At(samples, 110));
        Assert.Null(At(samples, 125));

        // A gap too long to bridge counts as lost, too.
        Assert.Null(At([Departing(60), Departing(90), Departing(300)], 150));
    }

    /// <summary>THY4LD, parked at Brussels, suddenly reported 13,788 m: 56 dB(A) at a station.</summary>
    [Fact]
    public void AParkedAircraftWithAnAbsurdAltitude_DoesNotTakeOff()
    {
        var samples = new[] { Point(0, 0, 0, 0, 0, true), Point(19, 0, 13_600, 0, 0, false) };
        for (var s = 0; s < 19; s++)
            Assert.Null(NoiseTrafficSampler.StateAt("abc", samples, T0.AddSeconds(s), Interpolator, Height));
    }
}

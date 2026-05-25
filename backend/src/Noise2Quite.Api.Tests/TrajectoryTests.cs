using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

// ─── OutlierFilterService tests ───────────────────────────────────────────────

public class OutlierFilterTests
{
    private static OutlierFilterService CreateFilter(OutlierFilterOptions? opts = null)
    {
        var options = Options.Create(opts ?? new OutlierFilterOptions());
        return new OutlierFilterService(options, NullLogger<OutlierFilterService>.Instance);
    }

    private static AircraftState State(
        string icao24     = "abc123",
        double lat        = 50.0,
        double lon        = 4.5,
        double? altM      = 5000.0,
        double? speed     = 250.0,
        double? track     = 90.0,
        bool   onGround   = false,
        string? callsign  = "TST123") =>
        new(icao24, callsign, "Belgium", lon, lat, altM, speed, track, onGround);

    private static TrajectoryPoint Prev(double lat = 50.0, double lon = 4.5) =>
        new(DateTime.UtcNow.AddSeconds(-30), lat, lon, 5000, 250, 90, false, false);

    // ── IsOutlier: valid state ──────────────────────────────────────────────

    [Fact]
    public void IsOutlier_ValidState_ReturnsFalse()
    {
        var filter = CreateFilter();
        filter.IsOutlier(State(), null).Should().BeFalse();
    }

    [Fact]
    public void IsOutlier_ValidStateWithPrevious_ReturnsFalse()
    {
        var filter = CreateFilter();
        filter.IsOutlier(State(lat: 50.01, lon: 4.51), Prev(50.0, 4.5)).Should().BeFalse();
    }

    // ── IsOutlier: high speed ───────────────────────────────────────────────

    [Fact]
    public void IsOutlier_HighSpeed_ReturnsTrue()
    {
        var filter = CreateFilter();
        filter.IsOutlier(State(speed: 400.0), null).Should().BeTrue();
    }

    [Fact]
    public void IsOutlier_SpeedAtCeiling_ReturnsFalse()
    {
        var filter = CreateFilter();
        // Exactly at the ceiling is valid
        filter.IsOutlier(State(speed: 350.0), null).Should().BeFalse();
    }

    // ── IsOutlier: altitude ─────────────────────────────────────────────────

    [Fact]
    public void IsOutlier_AltitudeExceedsCeiling_ReturnsTrue()
    {
        var filter = CreateFilter();
        filter.IsOutlier(State(altM: 20_000.0), null).Should().BeTrue();
    }

    // ── IsOutlier: position jump ────────────────────────────────────────────

    [Fact]
    public void IsOutlier_PositionJumpExceedsThreshold_ReturnsTrue()
    {
        var filter = CreateFilter();
        // ~555 km jump (5 degrees latitude ≈ 555 km)
        filter.IsOutlier(State(lat: 55.0, lon: 4.5), Prev(50.0, 4.5)).Should().BeTrue();
    }

    [Fact]
    public void IsOutlier_SmallPositionJump_ReturnsFalse()
    {
        var filter = CreateFilter();
        // ~1.1 km jump
        filter.IsOutlier(State(lat: 50.01, lon: 4.5), Prev(50.0, 4.5)).Should().BeFalse();
    }

    // ── IsOutlier: invalid lat/lon ──────────────────────────────────────────

    [Fact]
    public void IsOutlier_NullLatitude_ReturnsTrue()
    {
        var filter = CreateFilter();
        var s      = new AircraftState("abc", null, null, 4.5, null, 5000, 250, 90, false);
        filter.IsOutlier(s, null).Should().BeTrue();
    }

    // ── FilterForNoise: drops on-ground when configured ────────────────────

    [Fact]
    public void FilterForNoise_OnGround_DroppedWhenConfigured()
    {
        var filter  = CreateFilter(new OutlierFilterOptions { DropOnGroundFromNoise = true });
        var states  = new List<AircraftState> { State(onGround: true), State(onGround: false) };
        var tracks  = new Dictionary<string, AircraftTrajectory>();

        var result = filter.FilterForNoise(states, tracks);
        result.Should().HaveCount(1);
        result[0].OnGround.Should().BeFalse();
    }

    [Fact]
    public void FilterForNoise_OnGround_KeptWhenNotConfigured()
    {
        var filter  = CreateFilter(new OutlierFilterOptions { DropOnGroundFromNoise = false });
        var states  = new List<AircraftState> { State(onGround: true), State(onGround: false) };
        var tracks  = new Dictionary<string, AircraftTrajectory>();

        var result = filter.FilterForNoise(states, tracks);
        result.Should().HaveCount(2);
    }

    // ── Haversine helper ────────────────────────────────────────────────────

    [Fact]
    public void HaversineKm_SamePoint_ReturnsZero()
    {
        OutlierFilterService.HaversineKm(50.0, 4.5, 50.0, 4.5).Should().BeApproximately(0.0, 0.001);
    }

    [Fact]
    public void HaversineKm_OneDegreeLatitude_IsApproximately111Km()
    {
        var dist = OutlierFilterService.HaversineKm(0.0, 0.0, 1.0, 0.0);
        dist.Should().BeApproximately(111.2, 0.2);
    }
}

// ─── TrajectoryInterpolationService tests ────────────────────────────────────

public class TrajectoryInterpolationTests
{
    private static TrajectoryInterpolationService CreateService() => new();

    private static TrajectoryPoint Pt(double lat, double lon, DateTime t, double? alt = 5000, double? track = 90)
        => new(t, lat, lon, alt, 250, track, false, false);

    // ── Single point ───────────────────────────────────────────────────────

    [Fact]
    public void Interpolate_SinglePoint_ReturnsOnePointWhenInRange()
    {
        var svc = CreateService();
        var t0  = DateTime.UtcNow;
        var pts = new[] { Pt(50.0, 4.5, t0) };

        var result = svc.Interpolate(pts, t0, t0.AddSeconds(4));
        result.Should().NotBeEmpty();
    }

    [Fact]
    public void Interpolate_SinglePoint_ReturnsEmptyWhenOutOfRange()
    {
        var svc = CreateService();
        var t0  = DateTime.UtcNow.AddMinutes(-5); // way in the past
        var pts = new[] { Pt(50.0, 4.5, t0) };

        // Request window far after the single point
        var result = svc.Interpolate(pts, t0.AddMinutes(2), t0.AddMinutes(3));
        result.Should().BeEmpty();
    }

    // ── Two points: linear ─────────────────────────────────────────────────

    [Fact]
    public void Interpolate_TwoPoints_MidpointIsLinear()
    {
        var svc = CreateService();
        var t0  = DateTime.UtcNow;
        var t1  = t0.AddSeconds(30);
        var pts = new[] { Pt(50.0, 4.0, t0), Pt(51.0, 5.0, t1) };

        // Ask for the point exactly at the midpoint
        var mid = t0.AddSeconds(15);
        var result = svc.Interpolate(pts, mid, mid, TimeSpan.FromSeconds(30));

        result.Should().HaveCount(1);
        result[0].Lat.Should().BeApproximately(50.5, 0.001);
        result[0].Lon.Should().BeApproximately(4.5,  0.001);
    }

    // ── Four points: Catmull-Rom ────────────────────────────────────────────

    [Fact]
    public void Interpolate_FourPoints_ProducesCatmullRomOutput()
    {
        var svc = CreateService();
        var t0  = DateTime.UtcNow;
        var pts = new[]
        {
            Pt(50.0, 4.0, t0),
            Pt(50.1, 4.1, t0.AddSeconds(30)),
            Pt(50.3, 4.3, t0.AddSeconds(60)),
            Pt(50.6, 4.6, t0.AddSeconds(90)),
        };

        var result = svc.Interpolate(pts, t0, t0.AddSeconds(90), TimeSpan.FromSeconds(4));

        // Should produce ~23 steps (90/4 + 1)
        result.Should().HaveCountGreaterThan(20);

        // All latitudes should be within the bounding box of the control points
        foreach (var p in result)
        {
            p.Lat.Should().BeInRange(49.8, 51.0);
            p.Lon.Should().BeInRange(3.8,  4.9);
        }
    }

    // ── Quality levels ─────────────────────────────────────────────────────

    [Fact]
    public void ComputeQuality_ZeroSamples_ReturnsPoor()
    {
        TrajectoryInterpolationService.ComputeQuality(Array.Empty<TrajectoryPoint>())
            .Should().Be(TrackQuality.Poor);
    }

    [Fact]
    public void ComputeQuality_FourSamples_ReturnsImproving()
    {
        var pts = Enumerable.Range(0, 5)
            .Select(i => Pt(50 + i * 0.01, 4.5, DateTime.UtcNow.AddSeconds(i * 30)))
            .ToList();
        TrajectoryInterpolationService.ComputeQuality(pts)
            .Should().Be(TrackQuality.Improving);
    }

    [Fact]
    public void ComputeQuality_AtLeast20Samples_ReturnsGood()
    {
        var pts = Enumerable.Range(0, 20)
            .Select(i => Pt(50 + i * 0.01, 4.5, DateTime.UtcNow.AddSeconds(i * 30)))
            .ToList();
        TrajectoryInterpolationService.ComputeQuality(pts)
            .Should().Be(TrackQuality.Good);
    }

    // ── Angle interpolation (turn awareness) ───────────────────────────────

    [Fact]
    public void Interpolate_HeadingCrossesZero_InterpolatesShortWay()
    {
        var svc = CreateService();
        var t0  = DateTime.UtcNow;
        // Heading goes from 350° to 10° — short way is +20° not -340°
        var pts = new[]
        {
            Pt(50.0, 4.0, t0, track: 350),
            Pt(50.1, 4.1, t0.AddSeconds(30), track: 10),
        };

        var mid    = t0.AddSeconds(15);
        var result = svc.Interpolate(pts, mid, mid, TimeSpan.FromSeconds(30));
        result.Should().HaveCount(1);
        // Midpoint heading should be ~0° (short way through 0): between 355° and 365° mod 360
        var hdg = result[0].HeadingDeg!.Value % 360;
        var normalised = hdg < 0 ? hdg + 360 : hdg;
        (normalised >= 355 || normalised <= 5).Should().BeTrue(
            $"expected heading near 0° (short-way interpolation), got {hdg:F1}°");
    }

    // ── Step size ──────────────────────────────────────────────────────────

    [Fact]
    public void Interpolate_CustomStepSize_ProducesCorrectCount()
    {
        var svc = CreateService();
        var t0  = DateTime.UtcNow;
        var pts = new[]
        {
            Pt(50.0, 4.0, t0),
            Pt(50.1, 4.1, t0.AddSeconds(60)),
        };

        // 60-second span at 10-second steps → 7 points (t0, t0+10, …, t0+60)
        var result = svc.Interpolate(pts, t0, t0.AddSeconds(60), TimeSpan.FromSeconds(10));
        result.Should().HaveCount(7);
    }
}

// ─── PathSmootherService tests ────────────────────────────────────────────────

public class PathSmootherTests
{
    private static PathSmootherService CreateSmoother() => new();

    private static TrajectoryPoint Pt(double lat, double lon, int secondsOffset = 0)
        => new(DateTime.UtcNow.AddSeconds(secondsOffset), lat, lon, 5000, 250, 90, false, false);

    [Fact]
    public void Smooth_EmptyInput_ReturnsEmpty()
    {
        var svc    = CreateSmoother();
        var result = svc.Smooth([]);
        result.Should().BeEmpty();
    }

    [Fact]
    public void Smooth_SinglePoint_ReturnsThatPoint()
    {
        var svc    = CreateSmoother();
        var result = svc.Smooth([Pt(50.0, 4.5)]);
        result.Should().HaveCount(1);
        result[0].Lat.Should().BeApproximately(50.0, 0.0001);
    }

    [Fact]
    public void Smooth_TwoPoints_PreservesInputCount()
    {
        // After dropping Chaikin (TRACKS_REVIEW.md §3.A6), the smoother no longer
        // densifies between input samples — sub-4 s densification is now done by
        // the frontend Catmull-Rom evaluator. The Gaussian-only smoother returns
        // exactly as many points as the input.
        var svc    = CreateSmoother();
        var result = svc.Smooth([Pt(50.0, 4.0, 0), Pt(51.0, 5.0, 30)]);
        result.Should().HaveCount(2);
    }

    [Fact]
    public void Smooth_PreservesPointCount()
    {
        var svc = CreateSmoother();
        var pts = Enumerable.Range(0, 10)
            .Select(i => Pt(50.0 + i * 0.05, 4.0 + i * 0.05, i * 30))
            .ToList();

        var result = svc.Smooth(pts);

        // Gaussian smoothing operates in place: one output per input sample.
        result.Should().HaveCount(pts.Count);
    }

    [Fact]
    public void Smooth_CoordinatesStayWithinBounds()
    {
        var svc = CreateSmoother();
        var pts = new[]
        {
            Pt(50.0, 4.0, 0),
            Pt(50.3, 4.3, 30),
            Pt(50.7, 4.7, 60),
            Pt(51.0, 5.0, 90),
        };

        var result = svc.Smooth(pts);

        // Smoothed path must stay between original extreme values
        foreach (var p in result)
        {
            p.Lat.Should().BeInRange(49.9, 51.1);
            p.Lon.Should().BeInRange(3.9,  5.1);
        }
    }

    [Fact]
    public void Smooth_TimestampsAreMonotonicallyIncreasing()
    {
        var svc = CreateSmoother();
        var pts = Enumerable.Range(0, 6)
            .Select(i => Pt(50.0 + i * 0.1, 4.5, i * 30))
            .ToList();

        var result = svc.Smooth(pts);

        for (var i = 1; i < result.Count; i++)
            result[i].TimestampUtc.Should().BeOnOrAfter(result[i - 1].TimestampUtc);
    }

    [Fact]
    public void Smooth_NoOutlierFlagsOnOutput()
    {
        var svc    = CreateSmoother();
        var pts    = Enumerable.Range(0, 4)
            .Select(i => Pt(50.0 + i * 0.1, 4.5, i * 30))
            .ToList();

        var result = svc.Smooth(pts);

        result.Should().AllSatisfy(p => p.IsOutlier.Should().BeFalse());
    }

    [Fact]
    public void Smooth_EndpointsPreserved()
    {
        var svc  = CreateSmoother();
        var first = Pt(50.0, 4.0, 0);
        var last  = Pt(51.0, 5.0, 90);
        var pts   = new[] { first, Pt(50.4, 4.4, 30), Pt(50.7, 4.7, 60), last };

        var result = svc.Smooth(pts);

        result.First().Lat.Should().BeApproximately(first.Lat, 0.0001);
        result.First().Lon.Should().BeApproximately(first.Lon, 0.0001);
        result.Last().Lat.Should().BeApproximately(last.Lat,  0.0001);
        result.Last().Lon.Should().BeApproximately(last.Lon,  0.0001);
    }
}

// ─── OutlierFilterService.ReEvaluateOutliers tests ───────────────────────────

public class ReEvaluateOutliersTests
{
    private static OutlierFilterService CreateFilter(OutlierFilterOptions? opts = null)
    {
        var options = Options.Create(opts ?? new OutlierFilterOptions());
        return new OutlierFilterService(options, NullLogger<OutlierFilterService>.Instance);
    }

    private static TrajectoryPoint Pt(double lat, double lon, bool isOutlier = false, int secondsOffset = 0)
        => new(DateTime.UtcNow.AddSeconds(secondsOffset), lat, lon, 5000, 250, 90, false, isOutlier);

    [Fact]
    public void ReEvaluate_AllValid_NoneMarkedOutlier()
    {
        var filter = CreateFilter();
        var traj   = new AircraftTrajectory("abc123", DateTime.UtcNow);
        traj.Points.Add(Pt(50.0, 4.0));
        traj.Points.Add(Pt(50.01, 4.01, secondsOffset: 30));
        traj.Points.Add(Pt(50.02, 4.02, secondsOffset: 60));

        filter.ReEvaluateOutliers(traj);

        traj.Points.Should().AllSatisfy(p => p.IsOutlier.Should().BeFalse());
    }

    [Fact]
    public void ReEvaluate_JumpPoint_MarkedOutlier()
    {
        var filter = CreateFilter();
        var traj   = new AircraftTrajectory("abc123", DateTime.UtcNow);
        traj.Points.Add(Pt(50.0,  4.0,  secondsOffset: 0));
        traj.Points.Add(Pt(50.01, 4.01, secondsOffset: 30));   // valid
        traj.Points.Add(Pt(60.0,  4.01, secondsOffset: 60));   // huge jump → outlier
        traj.Points.Add(Pt(50.02, 4.02, secondsOffset: 90));   // should be ok again

        filter.ReEvaluateOutliers(traj);

        traj.Points[0].IsOutlier.Should().BeFalse();
        traj.Points[1].IsOutlier.Should().BeFalse();
        traj.Points[2].IsOutlier.Should().BeTrue();
        // Point after the outlier is measured from last valid (50.01), not from the outlier
        traj.Points[3].IsOutlier.Should().BeFalse();
    }

    [Fact]
    public void ReEvaluate_PreviouslyMistakenFlag_Corrected()
    {
        // Simulate a point that was wrongly flagged as outlier (e.g. initial single-point comparison)
        var filter = CreateFilter();
        var traj   = new AircraftTrajectory("abc123", DateTime.UtcNow);
        // Two consecutive close points — second one was incorrectly marked outlier before
        traj.Points.Add(Pt(50.0,  4.0,  isOutlier: false, secondsOffset: 0));
        traj.Points.Add(Pt(50.01, 4.01, isOutlier: true,  secondsOffset: 30)); // wrongly flagged

        filter.ReEvaluateOutliers(traj);

        // Should be corrected to valid (jump is only ~1.1 km)
        traj.Points[1].IsOutlier.Should().BeFalse();
    }

    [Fact]
    public void ReEvaluate_EmptyTrajectory_DoesNotThrow()
    {
        var filter = CreateFilter();
        var traj   = new AircraftTrajectory("abc123", DateTime.UtcNow);

        var act = () => filter.ReEvaluateOutliers(traj);
        act.Should().NotThrow();
    }
}



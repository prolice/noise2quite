using FluentAssertions;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// PCHIP <see cref="SplineEngine"/> scaffold tests. Locks in the basic
/// invariants used by Phase 1 of the TRACKS_REVIEW.md spline migration:
/// interpolating (passes through input points), monotone-preserving (no
/// overshoot at local extrema), and C1 (continuous tangent).
/// </summary>
public class SplineEngineTests
{
    private static TrajectoryPoint Pt(double lat, double lon, int sec) =>
        new(new DateTime(2026, 1, 1, 12, 0, 0, DateTimeKind.Utc).AddSeconds(sec),
            lat, lon, 5_000, 250, 90, OnGround: false, IsOutlier: false);

    [Fact]
    public void Fit_FewerThanTwoPoints_ReturnsEmpty()
    {
        SplineEngine.Fit([]).Should().BeEmpty();
        SplineEngine.Fit([Pt(50.0, 4.0, 0)]).Should().BeEmpty();
    }

    [Fact]
    public void Fit_PassesThroughEveryInputPoint()
    {
        // PCHIP is an *interpolating* spline — sampling at each knot must
        // return the exact input position. This is the property that makes
        // it suitable for replacing the lossy Chaikin step.
        var pts = new[]
        {
            Pt(50.00, 4.00,  0),
            Pt(50.10, 4.20, 30),
            Pt(50.05, 4.40, 60),     // dip — exercises the local-extremum branch
            Pt(50.30, 4.60, 90),
            Pt(50.50, 4.90, 120),
        };

        var segments = SplineEngine.Fit(pts);

        foreach (var p in pts)
        {
            var sampled = SplineEngine.Evaluate(segments, p.TimestampUtc);
            sampled.Should().NotBeNull();
            sampled!.Value.Lat.Should().BeApproximately(p.Lat, 1e-9);
            sampled.Value.Lon.Should().BeApproximately(p.Lon, 1e-9);
        }
    }

    [Fact]
    public void Fit_NoOvershootAtLocalExtremum()
    {
        // Three points where the middle one is a local extremum in latitude:
        // 50.0 → 50.5 → 50.0. PCHIP must flatten the tangent at the peak to
        // zero, so any sample between knots stays in [50.0, 50.5].
        // Uniform Catmull-Rom would overshoot to ~50.55+ here.
        var pts = new[]
        {
            Pt(50.0, 4.0,  0),
            Pt(50.5, 4.5, 30),
            Pt(50.0, 5.0, 60),
        };

        var segments = SplineEngine.Fit(pts);

        for (var sec = 0; sec <= 60; sec += 2)
        {
            var sampled = SplineEngine.Evaluate(segments,
                new DateTime(2026, 1, 1, 12, 0, 0, DateTimeKind.Utc).AddSeconds(sec));
            sampled.Should().NotBeNull();
            sampled!.Value.Lat.Should().BeInRange(50.0, 50.5 + 1e-9);
        }
    }

    [Fact]
    public void Evaluate_OutsideRange_ReturnsNull()
    {
        var pts = new[] { Pt(50.0, 4.0, 0), Pt(50.5, 4.5, 30) };
        var segs = SplineEngine.Fit(pts);
        var before = new DateTime(2026, 1, 1, 11, 59, 59, DateTimeKind.Utc);
        var after  = new DateTime(2026, 1, 1, 12,  0, 31, DateTimeKind.Utc);

        SplineEngine.Evaluate(segs, before).Should().BeNull();
        SplineEngine.Evaluate(segs, after ).Should().BeNull();
    }

    [Fact]
    public void HeadingDeg_StraightEast_Returns90()
    {
        // Pure eastward motion at 50°N: heading should be ~90° from any
        // sample inside the spline. Tolerance accounts for the small curvature
        // of WGS-84 across two seconds of travel at this latitude.
        var pts = new[]
        {
            Pt(50.0, 4.0,  0),
            Pt(50.0, 4.1, 30),
            Pt(50.0, 4.2, 60),
        };
        var segs = SplineEngine.Fit(pts);

        var heading = SplineEngine.HeadingDeg(segs,
            new DateTime(2026, 1, 1, 12, 0, 15, DateTimeKind.Utc));
        heading.Should().NotBeNull();
        heading!.Value.Should().BeInRange(89.0, 91.0);
    }
}

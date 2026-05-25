using Noise2Quite.Api.Common;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Acoustics;

/// <summary>
/// <b>Per-aircraft PCHIP spline engine — Phase 1 scaffold.</b>
///
/// <para>
/// Implements the single-source-of-truth approach described in
/// <em>TRACKS_REVIEW.md §5</em>: instead of stacking Gaussian → Chaikin →
/// Catmull-Rom → linear lerp across the existing tier1/tier2/tier3 caches,
/// fit one PCHIP (Piecewise Cubic Hermite Interpolating Polynomial) per
/// coordinate and let every consumer (animation, noise compute, debug)
/// evaluate that same spline.
/// </para>
///
/// <para>
/// PCHIP is monotonic, C1 continuous and locally rebuildable, so:
/// <list type="bullet">
///   <item>It passes through every input ADS-B point — no Chaikin-style drift.</item>
///   <item>The tangent is continuous, so heading derived from the derivative
///         is jump-free → no separate heading smoother needed.</item>
///   <item>Adding a new sample only invalidates the last 1-2 segments — past
///         segments stay frozen, which makes the "same value for same t"
///         invariant cheap to enforce.</item>
/// </list>
/// </para>
///
/// <para>
/// <b>Status:</b> scaffold only. The fit + evaluate kernels are implemented;
/// the wider migration to make this the only source of truth (Phases 2-3 of
/// the review) is intentionally left to a follow-up so the live pipeline is
/// not disturbed. A flag-gated <c>/api/tracks/window</c> endpoint can be
/// added in a follow-up commit once the kernels prove out against replayed
/// production traces.
/// </para>
/// </summary>
public sealed class SplineEngine
{
    /// <summary>
    /// One PCHIP segment between adjacent knots. Coefficients are stored in
    /// Hermite form (start value, end value, start tangent, end tangent) so
    /// evaluation is the standard cubic Hermite basis.
    /// </summary>
    public readonly record struct Segment(
        DateTime StartUtc,
        DateTime EndUtc,
        double   StartLat,
        double   EndLat,
        double   StartLon,
        double   EndLon,
        double   StartLatSlope,   // dLat/dt (degrees per second)
        double   EndLatSlope,
        double   StartLonSlope,
        double   EndLonSlope)
    {
        /// <summary>Evaluate the segment at <paramref name="utc"/>. Returns (lat, lon).</summary>
        public (double Lat, double Lon) Evaluate(DateTime utc)
        {
            var spanSec = (EndUtc - StartUtc).TotalSeconds;
            if (spanSec <= 0) return (StartLat, StartLon);

            var t = (utc - StartUtc).TotalSeconds / spanSec;
            t = Math.Clamp(t, 0.0, 1.0);

            // Standard cubic Hermite basis on [0, 1].
            // Slopes are scaled by spanSec to convert per-second tangents into
            // per-segment tangents (Hermite basis expects t ∈ [0,1]).
            var t2  = t * t;
            var t3  = t2 * t;
            var h00 =  2 * t3 - 3 * t2 + 1;
            var h10 =      t3 - 2 * t2 + t;
            var h01 = -2 * t3 + 3 * t2;
            var h11 =      t3 -     t2;

            var lat = h00 * StartLat
                    + h10 * (StartLatSlope * spanSec)
                    + h01 * EndLat
                    + h11 * (EndLatSlope   * spanSec);

            var lon = h00 * StartLon
                    + h10 * (StartLonSlope * spanSec)
                    + h01 * EndLon
                    + h11 * (EndLonSlope   * spanSec);

            return (lat, lon);
        }
    }

    /// <summary>
    /// Fit a PCHIP spline over a sequence of trajectory points (non-outlier,
    /// time-sorted). Returns one <see cref="Segment"/> per consecutive pair.
    /// When fewer than 2 points are supplied returns an empty list.
    /// </summary>
    public static IReadOnlyList<Segment> Fit(IReadOnlyList<TrajectoryPoint> points)
    {
        if (points.Count < 2) return [];

        // Compute per-coordinate PCHIP slopes (Fritsch-Carlson). The shape
        // preservation property keeps monotone runs monotone in the output,
        // so noisy ADS-B clusters don't generate overshooting loops the way
        // uniform Catmull-Rom would.
        var n        = points.Count;
        var latSlope = new double[n];
        var lonSlope = new double[n];

        // Secant slopes between adjacent samples (per-second).
        var dLat = new double[n - 1];
        var dLon = new double[n - 1];
        var dt   = new double[n - 1];

        for (var i = 0; i < n - 1; i++)
        {
            dt[i] = Math.Max((points[i + 1].TimestampUtc - points[i].TimestampUtc).TotalSeconds, 1e-6);
            dLat[i] = (points[i + 1].Lat - points[i].Lat) / dt[i];
            dLon[i] = (points[i + 1].Lon - points[i].Lon) / dt[i];
        }

        // Endpoint slopes — simple one-sided difference.
        latSlope[0]     = dLat[0];
        lonSlope[0]     = dLon[0];
        latSlope[n - 1] = dLat[n - 2];
        lonSlope[n - 1] = dLon[n - 2];

        // Interior slopes — Fritsch-Carlson weighted harmonic mean. When the
        // secants on either side of a knot have opposite signs (local extremum),
        // the slope is forced to zero, which is exactly what eliminates the
        // overshoot Catmull-Rom suffers from at sharp turns.
        for (var i = 1; i < n - 1; i++)
        {
            latSlope[i] = PchipSlope(dLat[i - 1], dLat[i], dt[i - 1], dt[i]);
            lonSlope[i] = PchipSlope(dLon[i - 1], dLon[i], dt[i - 1], dt[i]);
        }

        var segments = new Segment[n - 1];
        for (var i = 0; i < n - 1; i++)
        {
            segments[i] = new Segment(
                StartUtc:      points[i].TimestampUtc,
                EndUtc:        points[i + 1].TimestampUtc,
                StartLat:      points[i].Lat,
                EndLat:        points[i + 1].Lat,
                StartLon:      points[i].Lon,
                EndLon:        points[i + 1].Lon,
                StartLatSlope: latSlope[i],
                EndLatSlope:   latSlope[i + 1],
                StartLonSlope: lonSlope[i],
                EndLonSlope:   lonSlope[i + 1]);
        }
        return segments;
    }

    /// <summary>
    /// Evaluate <paramref name="segments"/> at <paramref name="utc"/>. Returns
    /// null when the time is outside the spline range — caller decides how to
    /// handle (clamp / extrapolate / drop).
    /// </summary>
    public static (double Lat, double Lon)? Evaluate(
        IReadOnlyList<Segment> segments,
        DateTime               utc)
    {
        if (segments.Count == 0) return null;
        if (utc < segments[0].StartUtc) return null;
        if (utc > segments[^1].EndUtc)  return null;

        // Binary search for the bracketing segment.
        var lo = 0;
        var hi = segments.Count - 1;
        while (lo < hi)
        {
            var mid = (lo + hi) >> 1;
            if (segments[mid].EndUtc < utc) lo = mid + 1; else hi = mid;
        }
        return segments[lo].Evaluate(utc);
    }

    /// <summary>
    /// Heading (degrees, 0–360) at <paramref name="utc"/> computed from a
    /// small central-difference around the evaluation point. Returns null
    /// when the heading cannot be determined (too few segments or zero motion).
    /// </summary>
    public static double? HeadingDeg(IReadOnlyList<Segment> segments, DateTime utc)
    {
        if (segments.Count == 0) return null;
        var delta = TimeSpan.FromSeconds(1);
        var prev  = Evaluate(segments, utc - delta);
        var next  = Evaluate(segments, utc + delta);
        if (prev is null || next is null) return null;

        var dist = Geo.HaversineM(prev.Value.Lat, prev.Value.Lon, next.Value.Lat, next.Value.Lon);
        if (dist < 0.5) return null; // marker is essentially stationary
        return Geo.BearingDeg(prev.Value.Lat, prev.Value.Lon, next.Value.Lat, next.Value.Lon);
    }

    // ── Helpers ──────────────────────────────────────────────────────────────

    /// <summary>
    /// Fritsch-Carlson PCHIP slope at an interior knot. Forces zero slope at
    /// local extrema, otherwise returns the weighted harmonic mean of the
    /// surrounding secant slopes.
    /// </summary>
    private static double PchipSlope(double dPrev, double dNext, double tPrev, double tNext)
    {
        // Opposite signs → local extremum → zero slope (this is the property
        // that kills the overshoot problem; uniform Catmull-Rom would produce
        // a non-zero tangent here and loop past the knot).
        if (dPrev * dNext <= 0) return 0;

        var w1 = 2 * tNext + tPrev;
        var w2 = tNext + 2 * tPrev;
        // Weighted harmonic mean — the reciprocal form so a tiny secant on
        // either side dominates the result (which is what produces monotone
        // shape preservation).
        return (w1 + w2) / (w1 / dPrev + w2 / dNext);
    }
}

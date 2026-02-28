using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Generates smooth interpolated positions at a configurable step (default 4 s)
/// from a per-aircraft trajectory history.
///
/// Algorithm:
///   • Fewer than 2 valid points  → single known position (Quality = Poor).
///   • 2–3 valid points           → linear interpolation (Quality = Poor/Improving).
///   • ≥ 4 valid points           → Catmull-Rom spline over (lat, lon) giving
///     smooth, curve-aware interpolation (Quality = Improving/Good).
///
/// Turn awareness:
///   Catmull-Rom naturally curves around control points, so a 30-second-apart
///   pair of headings that differ by ≥ 15° will produce a curved arc instead
///   of a straight line.  No extra logic is needed.
///
/// Altitude and heading are linearly interpolated between real samples.
/// </summary>
public sealed class TrajectoryInterpolationService
{
    private const int MinSamplesForGoodQuality = 20;
    private const int MinSamplesForImproving   = 5;

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Generates interpolated positions between <paramref name="fromUtc"/>
    /// and <paramref name="toUtc"/> at <paramref name="stepSize"/> intervals.
    ///
    /// <paramref name="history"/> must be sorted ascending by TimestampUtc and
    /// must NOT contain outlier points (call TrajectoryStoreService.GetValidPoints first).
    ///
    /// <paramref name="tier"/> is stamped on every output point so consumers
    /// know which data tier (raw valid or smoothed) the positions come from.
    /// </summary>
    public IReadOnlyList<InterpolatedPoint> Interpolate(
        IReadOnlyList<TrajectoryPoint> history,
        DateTime                       fromUtc,
        DateTime                       toUtc,
        TimeSpan?                      stepSize = null,
        PositionTier                   tier     = PositionTier.Interpolated)
    {
        var step   = stepSize ?? TimeSpan.FromSeconds(4);
        var result = new List<InterpolatedPoint>();

        if (history.Count == 0) return result;

        var quality = ComputeQuality(history);

        // Walk time axis
        for (var t = fromUtc; t <= toUtc; t += step)
        {
            var pt = history.Count == 1
                ? SinglePoint(history[0], t, quality, tier)
                : history.Count < 4
                    ? LinearInterpolate(history, t, quality, tier)
                    : CatmullRomInterpolate(history, t, quality, tier);

            if (pt is not null)
                result.Add(pt);
        }

        return result;
    }

    /// <summary>Classifies history quality based on sample count.</summary>
    public static TrackQuality ComputeQuality(IReadOnlyList<TrajectoryPoint> history)
        => history.Count >= MinSamplesForGoodQuality ? TrackQuality.Good
         : history.Count >= MinSamplesForImproving   ? TrackQuality.Improving
                                                      : TrackQuality.Poor;

    // ─── Interpolation kernels ────────────────────────────────────────────────

    private static InterpolatedPoint? SinglePoint(
        TrajectoryPoint p, DateTime t, TrackQuality q, PositionTier tier)
    {
        // Only emit if the timestamp is within ±30 s of the known point
        if (Math.Abs((t - p.TimestampUtc).TotalSeconds) > 30) return null;
        return new InterpolatedPoint(t, p.Lat, p.Lon, p.AltM, p.TrackDeg, q, tier);
    }

    private static InterpolatedPoint? LinearInterpolate(
        IReadOnlyList<TrajectoryPoint> pts, DateTime t, TrackQuality q, PositionTier tier)
    {
        // Find bracketing segment
        for (var i = 0; i < pts.Count - 1; i++)
        {
            var a = pts[i];
            var b = pts[i + 1];
            if (t < a.TimestampUtc || t > b.TimestampUtc) continue;

            var span = (b.TimestampUtc - a.TimestampUtc).TotalSeconds;
            if (span <= 0) return new InterpolatedPoint(t, a.Lat, a.Lon, a.AltM, a.TrackDeg, q, tier);

            var alpha = (t - a.TimestampUtc).TotalSeconds / span;
            return new InterpolatedPoint(
                TimestampUtc: t,
                Lat:          Lerp(a.Lat, b.Lat, alpha),
                Lon:          Lerp(a.Lon, b.Lon, alpha),
                AltM:         LerpNullable(a.AltM, b.AltM, alpha),
                HeadingDeg:   LerpAngle(a.TrackDeg, b.TrackDeg, alpha),
                Quality:      q,
                Tier:         tier);
        }

        // Extrapolate from last known point (dead-reckoning up to 30 s)
        var last = pts[^1];
        if ((t - last.TimestampUtc).TotalSeconds is > 0 and <= 30)
        {
            var prev  = pts[^2];
            var alpha = (t - prev.TimestampUtc).TotalSeconds
                      / (last.TimestampUtc - prev.TimestampUtc).TotalSeconds;
            alpha = Math.Min(alpha, 2.0); // cap extrapolation at 1× segment length
            return new InterpolatedPoint(
                TimestampUtc: t,
                Lat:          Lerp(prev.Lat, last.Lat, alpha),
                Lon:          Lerp(prev.Lon, last.Lon, alpha),
                AltM:         LerpNullable(prev.AltM, last.AltM, alpha),
                HeadingDeg:   last.TrackDeg,
                Quality:      q,
                Tier:         tier);
        }

        return null;
    }

    private static InterpolatedPoint? CatmullRomInterpolate(
        IReadOnlyList<TrajectoryPoint> pts, DateTime t, TrackQuality q, PositionTier tier)
    {
        // Find segment index so that pts[i] <= t <= pts[i+1]
        int seg = -1;
        for (var i = 0; i < pts.Count - 1; i++)
        {
            if (t >= pts[i].TimestampUtc && t <= pts[i + 1].TimestampUtc)
            { seg = i; break; }
        }

        if (seg < 0)
        {
            // Fallback to linear for out-of-range (extrapolation)
            return LinearInterpolate(pts, t, q, tier);
        }

        // Catmull-Rom needs 4 control points: p0, p1, p2, p3
        // where the curve goes from p1 to p2.
        var i1 = seg;
        var i0 = Math.Max(0,            i1 - 1);
        var i2 = Math.Min(pts.Count - 1, i1 + 1);
        var i3 = Math.Min(pts.Count - 1, i1 + 2);

        var p0 = pts[i0]; var p1 = pts[i1];
        var p2 = pts[i2]; var p3 = pts[i3];

        var span  = (p2.TimestampUtc - p1.TimestampUtc).TotalSeconds;
        if (span <= 0) return new InterpolatedPoint(t, p1.Lat, p1.Lon, p1.AltM, p1.TrackDeg, q, tier);

        var alpha = (t - p1.TimestampUtc).TotalSeconds / span;
        alpha = Math.Clamp(alpha, 0.0, 1.0);

        var lat = CatmullRom(p0.Lat, p1.Lat, p2.Lat, p3.Lat, alpha);
        var lon = CatmullRom(p0.Lon, p1.Lon, p2.Lon, p3.Lon, alpha);
        var alt = CatmullRomNullable(p0.AltM, p1.AltM, p2.AltM, p3.AltM, alpha);
        var hdg = LerpAngle(p1.TrackDeg, p2.TrackDeg, alpha);

        return new InterpolatedPoint(t, lat, lon, alt, hdg, q, tier);
    }

    // ─── Math helpers ─────────────────────────────────────────────────────────

    /// <summary>Standard Catmull-Rom spline at parameter <paramref name="t"/> ∈ [0, 1].</summary>
    private static double CatmullRom(double p0, double p1, double p2, double p3, double t)
    {
        var t2 = t * t;
        var t3 = t2 * t;
        return 0.5 * ((2.0 * p1)
            + (-p0 + p2) * t
            + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
            + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3);
    }

    private static double? CatmullRomNullable(double? p0, double? p1, double? p2, double? p3, double t)
    {
        if (p1 is null || p2 is null) return p1 ?? p2;
        return CatmullRom(p0 ?? p1.Value, p1.Value, p2.Value, p3 ?? p2.Value, t);
    }

    private static double Lerp(double a, double b, double t) => a + (b - a) * t;

    private static double? LerpNullable(double? a, double? b, double t)
        => a is null || b is null ? (a ?? b) : a.Value + (b.Value - a.Value) * t;

    /// <summary>Interpolates between two angles (degrees), always going the short way around.</summary>
    private static double? LerpAngle(double? a, double? b, double t)
    {
        if (a is null) return b;
        if (b is null) return a;
        var diff = ((b.Value - a.Value + 540.0) % 360.0) - 180.0;
        return (a.Value + diff * t + 360.0) % 360.0;
    }
}


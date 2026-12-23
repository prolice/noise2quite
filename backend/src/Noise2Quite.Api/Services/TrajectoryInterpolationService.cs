using Noise2Quite.Api.Common;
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
    /// <summary>Longest gap between two samples that is still bridged.</summary>
    public static readonly TimeSpan MaxGap = TimeSpan.FromSeconds(90);

    /// <summary>How long a position is carried on after the last sample of a flight.</summary>
    public static readonly TimeSpan MaxExtrapolation = TimeSpan.FromSeconds(30);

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
        var flights = SplitFlights(history);

        // Nothing exists outside the samples, whatever the caller asks for: the work stays
        // bounded by the length of the track. Whole steps keep the caller's time grid.
        var first = history[0].TimestampUtc - MaxExtrapolation;
        var last  = history[^1].TimestampUtc + MaxExtrapolation;
        if (step <= TimeSpan.Zero || fromUtc > last || toUtc < first) return result;
        if (fromUtc < first) fromUtc += (first - fromUtc).Ticks / step.Ticks * step;
        if (toUtc > last) toUtc = last;

        // Walk time axis
        for (var t = fromUtc; t <= toUtc; t += step)
        {
            var pt = tier == PositionTier.Raw
                ? Hold(history, t, quality)
                : Curve(FlightAt(flights, t), t, quality, tier);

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

    private static List<IReadOnlyList<TrajectoryPoint>> SplitFlights(IReadOnlyList<TrajectoryPoint> history)
    {
        var flights = new List<IReadOnlyList<TrajectoryPoint>>();
        var start   = 0;
        for (var i = 1; i <= history.Count; i++)
        {
            if (i < history.Count && history[i].TimestampUtc - history[i - 1].TimestampUtc <= MaxGap) continue;
            flights.Add(start == 0 && i == history.Count ? history : history.Skip(start).Take(i - start).ToList());
            start = i;
        }
        return flights;
    }

    private static IReadOnlyList<TrajectoryPoint> FlightAt(List<IReadOnlyList<TrajectoryPoint>> flights, DateTime t)
        => flights.LastOrDefault(f => f[0].TimestampUtc <= t) ?? flights[0];

    private static InterpolatedPoint? Curve(
        IReadOnlyList<TrajectoryPoint> pts, DateTime t, TrackQuality q, PositionTier tier)
        => pts.Count == 1
            ? SinglePoint(pts[0], t, q, tier)
            : HermiteInterpolate(pts, t, q, tier)
              ?? (pts.Count < 4
                  ? LinearInterpolate(pts, t, q, tier)
                  : CatmullRomInterpolate(pts, t, q, tier));

    /// <summary>Raw level: the last sample as received, until the next one arrives.</summary>
    private static InterpolatedPoint? Hold(IReadOnlyList<TrajectoryPoint> pts, DateTime t, TrackQuality q)
    {
        var i = FirstAtOrAfter(pts, t);
        if (i == pts.Count || pts[i].TimestampUtc > t) i--;
        if (i < 0) return null;

        var p       = pts[i];
        var bridged = i + 1 < pts.Count && pts[i + 1].TimestampUtc - p.TimestampUtc <= MaxGap;
        return bridged || t - p.TimestampUtc <= MaxExtrapolation
            ? new InterpolatedPoint(t, p.Lat, p.Lon, p.AltM, p.TrackDeg, q, PositionTier.Raw, p.SpeedMs, p.VerticalRateMs)
            : null;
    }

    /// <summary>
    /// Cubic Hermite curve: goes through both samples with the speed, heading and vertical rate
    /// they carry, so a turn between them keeps its shape. Null when these are missing or do not
    /// fit the distance covered; the caller then uses the positions alone.
    /// </summary>
    private static InterpolatedPoint? HermiteInterpolate(
        IReadOnlyList<TrajectoryPoint> pts, DateTime t, TrackQuality q, PositionTier tier)
    {
        var i = Segment(pts, t);
        if (i < 0) return null;
        var a = pts[i];
        var b = pts[i + 1];
        if (a.SpeedMs is not { } va || a.TrackDeg is not { } ta ||
            b.SpeedMs is not { } vb || b.TrackDeg is not { } tb) return null;

        var span     = (b.TimestampUtc - a.TimestampUtc).TotalSeconds;
        var expected = (va + vb) / 2.0 * span;
        var covered  = Geo.HaversineM(a.Lat, a.Lon, b.Lat, b.Lon);
        if (expected <= 0 || covered < 0.5 * expected || covered > 1.5 * expected) return null;

        const double rad = Math.PI / 180.0;
        var perDegree = Geo.EarthRadius_m * rad;
        var cosLat    = Math.Cos((a.Lat + b.Lat) / 2.0 * rad);
        var (latA, lonA) = (va * Math.Cos(ta * rad) / perDegree, va * Math.Sin(ta * rad) / (perDegree * cosLat));
        var (latB, lonB) = (vb * Math.Cos(tb * rad) / perDegree, vb * Math.Sin(tb * rad) / (perDegree * cosLat));

        var s = (t - a.TimestampUtc).TotalSeconds / span;
        double? alt = a.AltM is { } za && b.AltM is { } zb
            ? a.VerticalRateMs is { } ra && b.VerticalRateMs is { } rb
                ? Hermite(za, ra, zb, rb, span, s)
                : Lerp(za, zb, s)
            : a.AltM ?? b.AltM;

        var north = HermiteSlope(a.Lat, latA, b.Lat, latB, span, s);
        var east  = HermiteSlope(a.Lon, lonA, b.Lon, lonB, span, s) * cosLat;
        return new InterpolatedPoint(
            TimestampUtc: t,
            Lat:          Hermite(a.Lat, latA, b.Lat, latB, span, s),
            Lon:          Hermite(a.Lon, lonA, b.Lon, lonB, span, s),
            AltM:         alt,
            HeadingDeg:   (Math.Atan2(east, north) / rad + 360.0) % 360.0,
            Quality:      q,
            Tier:         tier);
    }

    /// <summary>Index of the first point at or after <paramref name="t"/>, or the count when there is none.</summary>
    private static int FirstAtOrAfter(IReadOnlyList<TrajectoryPoint> pts, DateTime t)
    {
        int lo = 0, hi = pts.Count;
        while (lo < hi)
        {
            var mid = (lo + hi) / 2;
            if (pts[mid].TimestampUtc < t) lo = mid + 1; else hi = mid;
        }
        return lo;
    }

    /// <summary>Index of the segment that contains <paramref name="t"/>, or -1 outside the points.</summary>
    private static int Segment(IReadOnlyList<TrajectoryPoint> pts, DateTime t)
        => pts.Count < 2 || t < pts[0].TimestampUtc || t > pts[^1].TimestampUtc
            ? -1
            : Math.Max(0, FirstAtOrAfter(pts, t) - 1);

    private static double Hermite(double a, double slopeA, double b, double slopeB, double span, double s)
    {
        var s2 = s * s;
        var s3 = s2 * s;
        return (2 * s3 - 3 * s2 + 1) * a + (s3 - 2 * s2 + s) * span * slopeA
             + (3 * s2 - 2 * s3) * b     + (s3 - s2) * span * slopeB;
    }

    private static double HermiteSlope(double a, double slopeA, double b, double slopeB, double span, double s)
        => 6 * (s - s * s) * (b - a) / span + (3 * s * s - 4 * s + 1) * slopeA + (3 * s * s - 2 * s) * slopeB;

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
        var i = Segment(pts, t);
        if (i >= 0)
        {
            var a = pts[i];
            var b = pts[i + 1];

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

            // The position goes on at the last known speed: stopped by the cap, an aircraft that
            // is no longer heard on final approach would hang in the air.
            var (lat, lon) = last is { SpeedMs: { } speed, TrackDeg: { } track }
                ? Ahead(last, speed * (t - last.TimestampUtc).TotalSeconds, track)
                : (Lerp(prev.Lat, last.Lat, alpha), Lerp(prev.Lon, last.Lon, alpha));
            return new InterpolatedPoint(
                TimestampUtc: t,
                Lat:          lat,
                Lon:          lon,
                AltM:         LerpNullable(prev.AltM, last.AltM, alpha),
                HeadingDeg:   last.TrackDeg,
                Quality:      q,
                Tier:         tier);
        }

        return null;
    }

    private static (double Lat, double Lon) Ahead(TrajectoryPoint p, double distance_m, double track_deg)
    {
        const double rad = Math.PI / 180.0;
        var perDegree = Geo.EarthRadius_m * rad;
        return (p.Lat + distance_m * Math.Cos(track_deg * rad) / perDegree,
                p.Lon + distance_m * Math.Sin(track_deg * rad) / (perDegree * Math.Cos(p.Lat * rad)));
    }

    private static InterpolatedPoint? CatmullRomInterpolate(
        IReadOnlyList<TrajectoryPoint> pts, DateTime t, TrackQuality q, PositionTier tier)
    {
        var seg = Segment(pts, t);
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


using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Produces a smooth, noise-free path from a sequence of valid trajectory points
/// using a two-pass algorithm:
///
///   Pass 1 — Gaussian-weighted moving average (kernel width = 3 positions, σ = 1.0).
///            Rounds off GPS jitter while preserving the overall flight arc.
///            Altitude and heading are averaged independently.
///
///   Pass 2 — Chaikin subdivision (2 iterations, ratio = 0.25 / 0.75).
///            Inserts new points between every consecutive pair so the path
///            stays between the measured positions and curves naturally through
///            turns.  TimestampUtc is linearly interpolated for new points.
///
/// Properties:
///   • Idempotent — always re-derived from the valid-point list, never accumulated.
///   • O(n) passes; negligible cost for typical track lengths (≤ 2 880 pts at 30s/24h).
///   • IsOutlier is always false on output (outliers were already excluded by caller).
///
/// Called by <see cref="TrajectoryStoreService"/> after every ingest cycle for
/// aircraft whose track changed in the new OpenSky batch.
/// </summary>
public sealed class PathSmootherService
{
    // ── Gaussian pass ──────────────────────────────────────────────────────────
    // Kernel: weights at offsets -1, 0, +1 with σ=1 → [0.274, 0.452, 0.274]
    private static readonly double[] GaussWeights = [0.274, 0.452, 0.274];

    // ── Chaikin pass ───────────────────────────────────────────────────────────
    private const double ChaikinQ = 0.25;   // near-start ratio
    private const double ChaikinR = 0.75;   // near-end   ratio
    private const int    ChaikinIterations = 2;

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Builds a smoothed list of <see cref="TrajectoryPoint"/> from the
    /// non-outlier points in <paramref name="rawValid"/>.
    ///
    /// Returns an empty list when fewer than 2 valid points are available
    /// (nothing to smooth — callers fall back to the raw valid list).
    /// </summary>
    public List<TrajectoryPoint> Smooth(IReadOnlyList<TrajectoryPoint> rawValid)
    {
        if (rawValid.Count < 2)
            return rawValid.Count == 1 ? [rawValid[0]] : [];

        // Pass 1 — Gaussian moving average
        var gauss = GaussianPass(rawValid);

        // Pass 2 — Chaikin subdivision (only if we have enough points to make it worthwhile)
        return gauss.Count >= 2 ? ChaikinPass(gauss, ChaikinIterations) : gauss;
    }

    // ─── Pass 1: Gaussian moving average ─────────────────────────────────────

    private static List<TrajectoryPoint> GaussianPass(IReadOnlyList<TrajectoryPoint> pts)
    {
        var result = new List<TrajectoryPoint>(pts.Count);

        for (var i = 0; i < pts.Count; i++)
        {
            // Pin the endpoints exactly — no boundary drift
            if (i == 0 || i == pts.Count - 1)
            {
                result.Add(pts[i] with { IsOutlier = false });
                continue;
            }

            // Gather available neighbours (kernel clamped at boundaries)
            var iMin = Math.Max(0, i - 1);
            var iMax = Math.Min(pts.Count - 1, i + 1);

            var wLat = 0.0; var wLon = 0.0;
            var wAlt = 0.0; var wHdg = 0.0;
            var wSum = 0.0; var wAltSum = 0.0; var wHdgSum = 0.0;

            for (var j = iMin; j <= iMax; j++)
            {
                // Map j-i ∈ {-1,0,+1} → kernel index 0,1,2
                var w   = GaussWeights[j - i + 1];
                var src = pts[j];

                wLat += w * src.Lat;
                wLon += w * src.Lon;
                wSum += w;

                if (src.AltM is { } a)   { wAlt    += w * a; wAltSum += w; }
                if (src.TrackDeg is { } h) { wHdg   += w * h; wHdgSum += w; }
            }

            result.Add(pts[i] with
            {
                Lat      = wLat / wSum,
                Lon      = wLon / wSum,
                AltM     = wAltSum  > 0 ? wAlt  / wAltSum  : pts[i].AltM,
                TrackDeg = wHdgSum  > 0 ? wHdg  / wHdgSum  : pts[i].TrackDeg,
                IsOutlier = false,
            });
        }

        return result;
    }

    // ─── Pass 2: Chaikin subdivision ─────────────────────────────────────────

    private static List<TrajectoryPoint> ChaikinPass(
        List<TrajectoryPoint> pts,
        int iterations)
    {
        var current = pts;

        for (var iter = 0; iter < iterations; iter++)
        {
            if (current.Count < 2) break;

            var next = new List<TrajectoryPoint>(current.Count * 2);

            // Always keep the first and last point exactly (no endpoint drift)
            next.Add(current[0]);

            for (var i = 0; i < current.Count - 1; i++)
            {
                var p0 = current[i];
                var p1 = current[i + 1];

                // Q = p0 * (1-q) + p1 * q
                var q = Blend(p0, p1, ChaikinQ);
                // R = p0 * (1-r) + p1 * r
                var r = Blend(p0, p1, ChaikinR);

                next.Add(q);
                next.Add(r);
            }

            next.Add(current[^1]);
            current = next;
        }

        return current;
    }

    // ─── Helpers ─────────────────────────────────────────────────────────────

    private static TrajectoryPoint Blend(TrajectoryPoint a, TrajectoryPoint b, double t)
    {
        var tsTicks = a.TimestampUtc.Ticks + (long)((b.TimestampUtc.Ticks - a.TimestampUtc.Ticks) * t);

        return new TrajectoryPoint(
            TimestampUtc: new DateTime(tsTicks, DateTimeKind.Utc),
            Lat:          a.Lat      + (b.Lat      - a.Lat)      * t,
            Lon:          a.Lon      + (b.Lon      - a.Lon)      * t,
            AltM:         BlendNullable(a.AltM,     b.AltM,     t),
            SpeedMs:      BlendNullable(a.SpeedMs,  b.SpeedMs,  t),
            TrackDeg:     BlendAngle(a.TrackDeg,    b.TrackDeg, t),
            OnGround:     t < 0.5 ? a.OnGround : b.OnGround,
            IsOutlier:    false);
    }

    private static double? BlendNullable(double? a, double? b, double t)
    {
        if (a.HasValue && b.HasValue) return a.Value + (b.Value - a.Value) * t;
        if (a.HasValue)               return a.Value;
        if (b.HasValue)               return b.Value;
        return null;
    }

    /// <summary>Blends two angles going the short way round (handles 359°→1° wrap).</summary>
    private static double? BlendAngle(double? a, double? b, double t)
    {
        if (a is null) return b;
        if (b is null) return a;
        var diff = ((b.Value - a.Value + 540.0) % 360.0) - 180.0;
        return (a.Value + diff * t + 360.0) % 360.0;
    }
}



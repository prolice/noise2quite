using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Produces a smooth, noise-free path from a sequence of valid trajectory points
/// using a single wider Gaussian-weighted moving average.
///
/// <para>
/// <b>Why no Chaikin?</b> Chaikin subdivision is an <i>approximating</i> spline:
/// the densified output does not pass through the input ADS-B samples, it
/// drifts inside their convex hull. For a noise model that derives 3-D distance
/// from aircraft to receiver this added a systematic spatial bias of ~50–100 m
/// near sharp turns. Sub-4 s densification is now done by the frontend
/// per-frame Catmull-Rom evaluator, where it costs zero in spatial bias
/// because the curve interpolates the original points exactly.
/// </para>
///
/// <para>
/// <b>Pass</b> — Gaussian moving average, kernel width k = 5, σ = 1.5.
/// Weights at offsets −2,−1,0,+1,+2: [0.061, 0.244, 0.390, 0.244, 0.061].
/// That ±2-sample window at 30 s polling = ±60 s — wide enough to suppress
/// GPS jitter, at the price of cutting tight turns. Speed and heading are averaged
/// as one velocity vector, so they stay tangent to the smoothed path and 359° and 1°
/// give north. Endpoints are pinned to prevent boundary drift.
/// </para>
///
/// Properties:
///   • Idempotent — always re-derived from the valid-point list, never accumulated.
///   • O(n); negligible cost for typical track lengths (≤ 120 pts at 30 s / 60 min).
///   • IsOutlier is always false on output (outliers were already excluded by caller).
///
/// Called by <see cref="TrajectoryStoreService"/> after every ingest cycle for
/// aircraft whose track changed in the new OpenSky batch.
/// </summary>
public sealed class PathSmootherService
{
    // ── Gaussian pass ──────────────────────────────────────────────────────────
    // Kernel width k = 5, σ = 1.5 → centred weights at offsets −2..+2.
    // Computed values (3-decimal): [0.061, 0.244, 0.390, 0.244, 0.061] — these
    // halve the residual jitter compared with the previous k=3 / σ=1 kernel
    // for the same signal preservation. Documented in TRACKS_REVIEW.md §3.A7.
    private static readonly double[] GaussWeights =
    [
        0.061, 0.244, 0.390, 0.244, 0.061,
    ];

    /// <summary>Half-width of the kernel (radius around the centre sample).</summary>
    private const int GaussRadius = 2;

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

        return GaussianPass(rawValid);
    }

    // ─── Gaussian moving average ─────────────────────────────────────────────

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

            // As many neighbours before as after: a lopsided kernel would drag the point
            // along the track, even on a straight line.
            var radius = Math.Min(GaussRadius, Math.Min(i, pts.Count - 1 - i));
            var iMin = i - radius;
            var iMax = i + radius;

            var wLat = 0.0; var wLon = 0.0;
            var wAlt = 0.0; var wAltSum = 0.0;
            var wVrt = 0.0; var wVrtSum = 0.0;
            var wSpd = 0.0; var wSpdSum = 0.0;
            var wSum = 0.0;
            var north = 0.0; var east = 0.0; var hasTrack = false;

            // Velocity vector when every sample has a speed, plain directions otherwise.
            var hasSpeeds = true;
            for (var j = iMin; j <= iMax; j++)
                hasSpeeds &= pts[j] is { SpeedMs: not null, TrackDeg: not null };

            for (var j = iMin; j <= iMax; j++)
            {
                // Map j-i ∈ [-GaussRadius, +GaussRadius] → kernel index 0..k-1
                var w   = GaussWeights[j - i + GaussRadius];
                var src = pts[j];

                wLat += w * src.Lat;
                wLon += w * src.Lon;
                wSum += w;

                if (src.AltM is { } a)   { wAlt    += w * a; wAltSum += w; }
                if (src.VerticalRateMs is { } vr) { wVrt += w * vr; wVrtSum += w; }
                if (src.SpeedMs is { } v) { wSpd += w * v; wSpdSum += w; }
                if (src.TrackDeg is { } h)
                {
                    var length = w * (hasSpeeds ? src.SpeedMs!.Value : 1.0);
                    north   += length * Math.Cos(h * Math.PI / 180.0);
                    east    += length * Math.Sin(h * Math.PI / 180.0);
                    hasTrack = true;
                }
            }

            result.Add(pts[i] with
            {
                Lat      = wLat / wSum,
                Lon      = wLon / wSum,
                AltM     = wAltSum  > 0 ? wAlt  / wAltSum  : pts[i].AltM,
                TrackDeg = hasTrack && Math.Sqrt(north * north + east * east) > 1e-6
                    ? (Math.Atan2(east, north) * 180.0 / Math.PI + 360.0) % 360.0
                    : pts[i].TrackDeg,
                SpeedMs = hasSpeeds ? Math.Sqrt(north * north + east * east) / wSum
                    : wSpdSum > 0 ? wSpd / wSpdSum : null,
                VerticalRateMs = wVrtSum > 0 ? wVrt / wVrtSum : null,
                IsOutlier = false,
            });
        }

        return result;
    }
}



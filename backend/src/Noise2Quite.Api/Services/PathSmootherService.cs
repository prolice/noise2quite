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
/// GPS jitter without smearing real turn dynamics. Altitude and heading are
/// averaged independently. Endpoints are pinned to prevent boundary drift.
/// </para>
///
/// Properties:
///   • Idempotent — always re-derived from the valid-point list, never accumulated.
///   • O(n); negligible cost for typical track lengths (≤ 2 880 pts at 30 s / 24 h).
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

            // Gather available neighbours (kernel clamped at boundaries)
            var iMin = Math.Max(0, i - GaussRadius);
            var iMax = Math.Min(pts.Count - 1, i + GaussRadius);

            var wLat = 0.0; var wLon = 0.0;
            var wAlt = 0.0; var wHdg = 0.0;
            var wSum = 0.0; var wAltSum = 0.0; var wHdgSum = 0.0;

            for (var j = iMin; j <= iMax; j++)
            {
                // Map j-i ∈ [-GaussRadius, +GaussRadius] → kernel index 0..k-1
                var w   = GaussWeights[j - i + GaussRadius];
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
}



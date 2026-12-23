using Noise2Quite.Api.Common;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Removes the jitter of the valid samples of one flight, without bending its path.
///
/// <para>
/// <b>Straight flight</b>: Gaussian moving average over 5 samples (σ = 1.5), about ±60 s.
/// Samples are not evenly spaced (18 to 42 s with OpenSky), so their average position belongs to
/// their average time: it is moved along the average velocity to the time of the sample. Without
/// that, the aircraft was about 360 m ahead of or behind its real position.
/// </para>
///
/// <para>
/// <b>Turn</b>: the sample is kept as received. An average always falls inside the turn, by more
/// than 1 km, whereas ADS-B positions are a few metres off. A sample without speed or track is also
/// kept: nothing tells whether the aircraft is turning.
/// </para>
///
/// Speed and heading are averaged as one velocity vector, so 359° and 1° give north. The first and
/// last samples are never changed. Always computed again from the valid samples, never accumulated.
/// </summary>
public sealed class PathSmootherService
{
    /// <summary>Weights at offsets −2..+2.</summary>
    public static readonly double[] GaussWeights = [0.061, 0.244, 0.390, 0.244, 0.061];

    /// <summary>Above this rate between two samples (3° in 30 s), the aircraft is turning.</summary>
    public const double TurnRateDegPerSec = 0.1;

    private const int GaussRadius = 2;

    /// <summary>
    /// One smoothed point per valid sample, at the same time.
    /// </summary>
    public List<TrajectoryPoint> Smooth(IReadOnlyList<TrajectoryPoint> rawValid)
    {
        var result = new List<TrajectoryPoint>(rawValid.Count);
        for (var i = 0; i < rawValid.Count; i++)
        {
            // As many neighbours before as after: a lopsided average would drag the point along the track.
            var radius = Math.Min(GaussRadius, Math.Min(i, rawValid.Count - 1 - i));
            result.Add((radius > 0 && IsSteady(rawValid, i)
                ? Average(rawValid, i, radius)
                : rawValid[i]) with { IsOutlier = false });
        }
        return result;
    }

    /// <summary>True when speeds and tracks are known and no turn is seen from two samples before to two after.</summary>
    private static bool IsSteady(IReadOnlyList<TrajectoryPoint> pts, int i)
    {
        var first = Math.Max(0, i - GaussRadius);
        var last  = Math.Min(pts.Count - 1, i + GaussRadius);
        for (var j = first; j <= last; j++)
        {
            if (pts[j] is not { SpeedMs: not null, TrackDeg: { } track }) return false;
            if (j == first) continue;
            var turn    = Math.Abs(Math.IEEERemainder(track - pts[j - 1].TrackDeg!.Value, 360));
            var seconds = (pts[j].TimestampUtc - pts[j - 1].TimestampUtc).TotalSeconds;
            if (turn >= TurnRateDegPerSec * seconds) return false;
        }
        return true;
    }

    private static TrajectoryPoint Average(IReadOnlyList<TrajectoryPoint> pts, int i, int radius)
    {
        const double degToRad = Math.PI / 180, metresPerDeg = Geo.EarthRadius_m * degToRad;
        double sum = 0, lat = 0, lon = 0, north = 0, east = 0, late = 0;
        double alt = 0, altSum = 0, altLate = 0, climb = 0, climbSum = 0;

        for (var j = i - radius; j <= i + radius; j++)
        {
            var w = GaussWeights[j - i + GaussRadius];
            var p = pts[j];
            var seconds = (pts[i].TimestampUtc - p.TimestampUtc).TotalSeconds;
            sum   += w;
            lat   += w * p.Lat;
            lon   += w * p.Lon;
            late  += w * seconds;
            north += w * p.SpeedMs!.Value * Math.Cos(p.TrackDeg!.Value * degToRad);
            east  += w * p.SpeedMs!.Value * Math.Sin(p.TrackDeg!.Value * degToRad);
            if (p.AltM is { } a)            { alt += w * a; altLate += w * seconds; altSum += w; }
            if (p.VerticalRateMs is { } vr) { climb += w * vr; climbSum += w; }
        }

        north /= sum; east /= sum; late /= sum;
        double? rate = climbSum > 0 ? climb / climbSum : null;
        var speed = Math.Sqrt(north * north + east * east);

        return pts[i] with
        {
            Lat            = lat / sum + north * late / metresPerDeg,
            Lon            = lon / sum + east  * late / (metresPerDeg * Math.Cos(pts[i].Lat * degToRad)),
            AltM           = altSum > 0 ? (alt + (rate ?? 0) * altLate) / altSum : null,
            SpeedMs        = speed,
            TrackDeg       = speed > 1e-6 ? (Math.Atan2(east, north) / degToRad + 360) % 360 : pts[i].TrackDeg,
            VerticalRateMs = rate,
        };
    }
}

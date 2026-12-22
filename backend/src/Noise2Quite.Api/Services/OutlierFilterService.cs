using Microsoft.Extensions.Options;
using Noise2Quite.Api.Common;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Detects and removes abnormal aircraft positions before they are stored in the trajectory.
///
/// Checks per aircraft state:
///   1. Latitude / longitude out of range
///   2. Barometric altitude above the configured ceiling
///   3. Speed above the configured ceiling
///   4. Position jump too large compared to the aircraft's previous known position
///
/// The service is stateless and thread-safe (no mutable fields).
/// </summary>
public sealed class OutlierFilterService
{
    private readonly OutlierFilterOptions               _opts;
    private readonly ILogger<OutlierFilterService>      _log;

    public OutlierFilterService(
        IOptions<OutlierFilterOptions>  opts,
        ILogger<OutlierFilterService>   log)
    {
        _opts = opts.Value;
        _log  = log;
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Returns true when <paramref name="current"/> is considered an outlier.
    /// <paramref name="previous"/> may be null (first observation of the aircraft).
    /// <paramref name="capturedAtUtc"/> is the timestamp assigned to <paramref name="current"/>
    /// by the ingest pipeline — used to compute the implied speed between samples.
    ///
    /// <para>
    /// The position-jump test is <b>speed-aware</b>: a 50 km step in 30 s is
    /// impossible, but the same 50 km step after a 5-minute coverage gap is a
    /// perfectly normal transit. The previous flat-distance test
    /// (<c>MaxPositionJumpKm</c>) rejected legitimate positions whenever the
    /// feed had a short outage. We now compare the implied speed
    /// <c>(dist / dt)</c> against <see cref="OutlierFilterOptions.MaxImpliedSpeedKmPerMin"/>
    /// and only fall back to the flat cap when <c>dt &lt;= 0</c>.
    /// </para>
    /// </summary>
    public bool IsOutlier(AircraftState current, TrajectoryPoint? previous, DateTime? capturedAtUtc = null)
    {
        var effectiveCapturedAt = capturedAtUtc ?? DateTime.UtcNow;
        // Null / impossible lat-lon
        if (current.Latitude  is null || current.Longitude is null) return true;
        if (current.Latitude  < -90 || current.Latitude  > 90)     return true;
        if (current.Longitude < -180 || current.Longitude > 180)    return true;

        // Altitude ceiling
        if (current.BaroAltitude is { } alt && alt > _opts.MaxAltitudeM)
        {
            _log.LogTrace("[Outlier] {Icao24} altitude {Alt:F0}m exceeds ceiling {Max}m.",
                current.Icao24, alt, _opts.MaxAltitudeM);
            return true;
        }

        // Speed ceiling (reported velocity, when available)
        if (current.Velocity is { } spd && spd > _opts.MaxSpeedMs)
        {
            _log.LogTrace("[Outlier] {Icao24} speed {Spd:F1}m/s exceeds ceiling {Max}m/s.",
                current.Icao24, spd, _opts.MaxSpeedMs);
            return true;
        }

        // Implied-speed jump vs. previous sample
        if (previous is not null)
        {
            var jumpKm = Geo.HaversineKm(
                previous.Lat, previous.Lon,
                current.Latitude.Value, current.Longitude.Value);

            if (IsImpliedSpeedTooHigh(jumpKm, previous.TimestampUtc, effectiveCapturedAt,
                    out var impliedKmPerMin))
            {
                _log.LogTrace(
                    "[Outlier] {Icao24} implied speed {Speed:F1} km/min over {Jump:F1}km exceeds {Max} km/min.",
                    current.Icao24, impliedKmPerMin, jumpKm, _opts.MaxImpliedSpeedKmPerMin);
                return true;
            }
        }

        return false;
    }

    /// <summary>
    /// Computes the implied speed (km/min) between two samples and decides
    /// whether it exceeds <see cref="OutlierFilterOptions.MaxImpliedSpeedKmPerMin"/>.
    /// When <paramref name="dt"/> &lt;= 0 we cannot compute a speed, so we fall
    /// back to the flat <see cref="OutlierFilterOptions.MaxPositionJumpKm"/> cap.
    /// </summary>
    private bool IsImpliedSpeedTooHigh(
        double  jumpKm,
        DateTime previousUtc,
        DateTime currentUtc,
        out double impliedKmPerMin)
    {
        var dtSec = (currentUtc - previousUtc).TotalSeconds;
        if (dtSec <= 0)
        {
            // No time delta available — apply the conservative flat cap.
            impliedKmPerMin = double.PositiveInfinity;
            return jumpKm > _opts.MaxPositionJumpKm;
        }

        impliedKmPerMin = jumpKm / (dtSec / 60.0);
        return jumpKm > _opts.MaxImpliedSpeedKmPerMin * dtSec / 60.0 + _opts.JumpToleranceKm;
    }

    /// <summary>
    /// Filters a batch of states, tagging each as outlier or not based on existing tracks.
    /// Returns only the valid (non-outlier) states suitable for trajectory ingest + noise computation.
    /// The raw states (with outlier flag) are still ingested by the trajectory store separately.
    /// <paramref name="capturedAtUtc"/> is the timestamp assigned to the whole batch.
    /// </summary>
    public IReadOnlyList<AircraftState> FilterForNoise(
        IReadOnlyList<AircraftState>                          states,
        IReadOnlyDictionary<string, AircraftTrajectory>       existingTracks,
        DateTime?                                             capturedAtUtc = null)
    {
        var effectiveCapturedAt = capturedAtUtc ?? DateTime.UtcNow;
        var result = new List<AircraftState>(states.Count);

        foreach (var ac in states)
        {
            // On-ground aircraft are excluded from noise computation (configurable)
            if (_opts.DropOnGroundFromNoise && ac.OnGround)
                continue;

            TrajectoryPoint? last = null;
            if (existingTracks.TryGetValue(ac.Icao24, out var track) && track.Points.Count > 0)
                last = track.Points[^1];

            if (!IsOutlier(ac, last, effectiveCapturedAt))
                result.Add(ac);
        }

        return result;
    }

    /// <summary>
    /// Re-evaluates outlier flags for every point in <paramref name="trajectory"/>
    /// using the full history instead of just comparing each point to its immediate
    /// predecessor.
    ///
    /// Algorithm:
    ///   1. Clear all existing IsOutlier flags.
    ///   2. Walk forward through the points list, keeping a cursor on the last
    ///      VALID (non-outlier) point.
    ///   3. A point is an outlier if it fails any hard constraint (lat/lon range,
    ///      altitude ceiling, speed ceiling) OR if its distance from the last valid
    ///      point exceeds <see cref="OutlierFilterOptions.MaxPositionJumpKm"/>.
    ///   4. Replace each point's IsOutlier flag in-place (records are immutable,
    ///      so this rebuilds the list).
    ///
    /// Must be called under the trajectory lock.
    /// </summary>
    public void ReEvaluateOutliers(AircraftTrajectory trajectory)
    {
        var pts = trajectory.Points;
        if (pts.Count == 0) return;

        var seed = FirstTrustedIndex(pts);
        TrajectoryPoint? lastValid = null;
        for (var i = 0; i < pts.Count; i++)
        {
            var p = pts[i];

            // Position jump vs last valid point — speed-aware (km/min)
            var isOutlier = i < seed || BreaksHardLimit(p)
                         || (lastValid is not null && IsJump(lastValid, p));

            // Rebuild the record with the updated flag if it changed
            if (isOutlier != p.IsOutlier)
                pts[i] = p with { IsOutlier = isOutlier };

            if (!isOutlier)
                lastValid = pts[i];
        }
    }

    /// <summary>
    /// Index of the point the walk starts from. A wrong first point would reject all the good
    /// ones after it, so it must agree with the next one; if not, the first two neighbours that
    /// do agree win. With no agreement yet, the oldest plausible point is kept.
    /// </summary>
    private int FirstTrustedIndex(IReadOnlyList<TrajectoryPoint> pts)
    {
        const int candidates = 4;
        var plausible = Enumerable.Range(0, pts.Count)
            .Where(i => !BreaksHardLimit(pts[i])).Take(candidates).ToList();

        for (var k = 0; k + 1 < plausible.Count; k++)
            if (!IsJump(pts[plausible[k]], pts[plausible[k + 1]]))
                return plausible[k];
        return plausible.Count > 0 ? plausible[0] : 0;
    }

    /// <summary>Impossible coordinates, altitude or reported speed.</summary>
    private bool BreaksHardLimit(TrajectoryPoint p)
        => p.Lat < -90 || p.Lat > 90
        || p.Lon < -180 || p.Lon > 180
        || (p.AltM    is { } a && a > _opts.MaxAltitudeM)
        || (p.SpeedMs is { } s && s > _opts.MaxSpeedMs);

    private bool IsJump(TrajectoryPoint from, TrajectoryPoint to)
        => IsImpliedSpeedTooHigh(Geo.HaversineKm(from.Lat, from.Lon, to.Lat, to.Lon),
            from.TimestampUtc, to.TimestampUtc, out _);

    /// <summary>
    /// Kept as a stable public entry-point for callers that import this helper
    /// directly. Delegates to the canonical implementation in <see cref="Geo"/>.
    /// </summary>
    public static double HaversineKm(double lat1, double lon1, double lat2, double lon2)
        => Geo.HaversineKm(lat1, lon1, lat2, lon2);
}



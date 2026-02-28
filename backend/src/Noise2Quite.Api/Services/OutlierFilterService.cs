using Microsoft.Extensions.Options;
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
    /// </summary>
    public bool IsOutlier(AircraftState current, TrajectoryPoint? previous)
    {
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

        // Speed ceiling
        if (current.Velocity is { } spd && spd > _opts.MaxSpeedMs)
        {
            _log.LogTrace("[Outlier] {Icao24} speed {Spd:F1}m/s exceeds ceiling {Max}m/s.",
                current.Icao24, spd, _opts.MaxSpeedMs);
            return true;
        }

        // Position jump vs. previous sample
        if (previous is not null)
        {
            var jumpKm = HaversineKm(
                previous.Lat, previous.Lon,
                current.Latitude.Value, current.Longitude.Value);

            if (jumpKm > _opts.MaxPositionJumpKm)
            {
                _log.LogTrace("[Outlier] {Icao24} jump {Jump:F1}km exceeds {Max}km.",
                    current.Icao24, jumpKm, _opts.MaxPositionJumpKm);
                return true;
            }
        }

        return false;
    }

    /// <summary>
    /// Filters a batch of states, tagging each as outlier or not based on existing tracks.
    /// Returns only the valid (non-outlier) states suitable for trajectory ingest + noise computation.
    /// The raw states (with outlier flag) are still ingested by the trajectory store separately.
    /// </summary>
    public IReadOnlyList<AircraftState> FilterForNoise(
        IReadOnlyList<AircraftState>                          states,
        IReadOnlyDictionary<string, AircraftTrajectory>       existingTracks)
    {
        var result = new List<AircraftState>(states.Count);

        foreach (var ac in states)
        {
            // On-ground aircraft are excluded from noise computation (configurable)
            if (_opts.DropOnGroundFromNoise && ac.OnGround)
                continue;

            TrajectoryPoint? last = null;
            if (existingTracks.TryGetValue(ac.Icao24, out var track) && track.Points.Count > 0)
                last = track.Points[^1];

            if (!IsOutlier(ac, last))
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

        TrajectoryPoint? lastValid = null;
        for (var i = 0; i < pts.Count; i++)
        {
            var p = pts[i];

            // Hard constraints (altitude, speed, coordinate range)
            var hardFail = p.Lat < -90 || p.Lat > 90
                        || p.Lon < -180 || p.Lon > 180
                        || (p.AltM   is { } a && a > _opts.MaxAltitudeM)
                        || (p.SpeedMs is { } s && s > _opts.MaxSpeedMs);

            // Position jump vs last valid point
            bool jumpFail = false;
            if (!hardFail && lastValid is not null)
            {
                var km = HaversineKm(lastValid.Lat, lastValid.Lon, p.Lat, p.Lon);
                jumpFail = km > _opts.MaxPositionJumpKm;
            }

            var isOutlier = hardFail || jumpFail;

            // Rebuild the record with the updated flag if it changed
            if (isOutlier != p.IsOutlier)
                pts[i] = p with { IsOutlier = isOutlier };

            if (!isOutlier)
                lastValid = pts[i];
        }
    }

    public static double HaversineKm(double lat1, double lon1, double lat2, double lon2)
    {
        const double r = 6_371.0;
        var dLat = (lat2 - lat1) * Math.PI / 180.0;
        var dLon = (lon2 - lon1) * Math.PI / 180.0;
        var a = Math.Sin(dLat / 2) * Math.Sin(dLat / 2)
              + Math.Cos(lat1 * Math.PI / 180.0)
              * Math.Cos(lat2 * Math.PI / 180.0)
              * Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
        return r * 2.0 * Math.Atan2(Math.Sqrt(a), Math.Sqrt(1 - a));
    }
}



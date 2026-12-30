using Noise2Quite.Api.Common;

namespace Noise2Quite.Api.Services;

/// <summary>Where a flight was the nearest to a place.</summary>
/// <param name="Distance_m">In a straight line, height included.</param>
/// <param name="Side_m">On the ground, to the point below the aircraft.</param>
/// <param name="Height_m">Above the place, not above the airport.</param>
/// <param name="Estimated">In the part of the flight that the receivers do not hear, close to the runway.</param>
public sealed record Approach(DateTime Utc, double Distance_m, double Side_m, double Height_m, bool Estimated)
{
    /// <summary>
    /// "Overhead" as the British Civil Aviation Authority counts it (CAP 1498): seen at 48.5° or more above the
    /// horizon, and no higher than 7,000 ft.
    /// </summary>
    public const double OverheadDeg = 48.5, OverheadMaxHeight_m = 7000 * 0.3048;

    public double Elevation_deg => Math.Atan2(Height_m, Side_m) * 180 / Math.PI;
    public bool   Overhead      => Height_m <= OverheadMaxHeight_m && Elevation_deg >= OverheadDeg;

    /// <summary>
    /// Null when the flight is never in the air with a known altitude during this period. Between two points it goes
    /// straight; where nothing is received for too long, nothing is known.
    /// </summary>
    public static Approach? Of(PastFlight flight, double lat, double lon, double ground_m, DateTime from, DateTime to)
    {
        const double perLat = Geo.EarthRadius_m * Math.PI / 180;
        var perLon = perLat * Math.Cos(lat * Math.PI / 180);
        Approach? best = null;
        var points = flight.Points;
        for (var i = 0; i < points.Count; i++)
        {
            var a = points[i];
            var b = points[Math.Min(i + 1, points.Count - 1)];
            if (a.OnGround || a.AltM is not { } low) continue;
            var span = (b.TimestampUtc - a.TimestampUtc).TotalSeconds;
            if (b.OnGround || b.AltM is null || span is <= 0 or > PastTrafficService.MaxGapSeconds) (b, span) = (a, 0);
            if (a.TimestampUtc > to || b.TimestampUtc < from) continue;

            double x = (a.Lon - lon) * perLon, y = (a.Lat - lat) * perLat, z = low - ground_m;
            double dx = (b.Lon - a.Lon) * perLon, dy = (b.Lat - a.Lat) * perLat, dz = b.AltM!.Value - low;
            var length2 = dx * dx + dy * dy + dz * dz;
            var t = length2 > 0 ? -(x * dx + y * dy + z * dz) / length2 : 0;
            // Within this part, and within the period.
            var (first, last) = span > 0 ? (Math.Max(0, (from - a.TimestampUtc).TotalSeconds / span), Math.Min(1, (to - a.TimestampUtc).TotalSeconds / span)) : (0, 0);
            if (span == 0 && a.TimestampUtc < from) continue;
            t = Math.Clamp(t, first, Math.Max(first, last));
            var (px, py, pz) = (x + dx * t, y + dy * t, z + dz * t);
            var distance = Math.Sqrt(px * px + py * py + pz * pz);
            if (best is null || distance < best.Distance_m)
                best = new Approach(a.TimestampUtc.AddSeconds(span * t), distance, Math.Sqrt(px * px + py * py), pz, i < flight.Before || i >= points.Count - flight.After);
        }
        return best;
    }
}

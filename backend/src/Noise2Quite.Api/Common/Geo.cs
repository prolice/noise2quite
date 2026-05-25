namespace Noise2Quite.Api.Common;

/// <summary>
/// Geographic helpers shared by every backend service that needs to reason
/// about distance, bearing or position deltas in WGS-84.
///
/// Before this file each service inlined its own Haversine implementation
/// (OutlierFilterService, VirtualNoiseComputerService, Tier2SmoothCacheService)
/// — five copies with subtly different constants. This single source of truth
/// removes that drift risk.
/// </summary>
public static class Geo
{
    /// <summary>Mean Earth radius (metres) — IUGG value, used for all distance helpers.</summary>
    public const double EarthRadius_m  = 6_371_000.0;

    /// <summary>Mean Earth radius (kilometres). Convenience for km-domain callers.</summary>
    public const double EarthRadius_km = 6_371.0;

    /// <summary>
    /// Great-circle distance (kilometres) between two WGS-84 points.
    /// Haversine formula — accurate to a few cm at terrestrial ranges.
    /// </summary>
    public static double HaversineKm(double lat1, double lon1, double lat2, double lon2)
    {
        var dLat = (lat2 - lat1) * Math.PI / 180.0;
        var dLon = (lon2 - lon1) * Math.PI / 180.0;
        var a    = Math.Sin(dLat / 2) * Math.Sin(dLat / 2)
                 + Math.Cos(lat1 * Math.PI / 180.0)
                 * Math.Cos(lat2 * Math.PI / 180.0)
                 * Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
        return EarthRadius_km * 2.0 * Math.Atan2(Math.Sqrt(a), Math.Sqrt(1 - a));
    }

    /// <summary>
    /// Great-circle distance (metres) between two WGS-84 points.
    /// </summary>
    public static double HaversineM(double lat1, double lon1, double lat2, double lon2)
        => HaversineKm(lat1, lon1, lat2, lon2) * 1000.0;

    /// <summary>
    /// Initial bearing (compass degrees, 0–360) from (lat1,lon1) to (lat2,lon2).
    /// Standard spherical-trigonometry formula. 0° = north, 90° = east.
    /// </summary>
    public static double BearingDeg(double lat1, double lon1, double lat2, double lon2)
    {
        var φ1 = lat1 * Math.PI / 180.0;
        var φ2 = lat2 * Math.PI / 180.0;
        var Δλ = (lon2 - lon1) * Math.PI / 180.0;

        var y = Math.Sin(Δλ) * Math.Cos(φ2);
        var x = Math.Cos(φ1) * Math.Sin(φ2) - Math.Sin(φ1) * Math.Cos(φ2) * Math.Cos(Δλ);

        var bearing = Math.Atan2(y, x) * 180.0 / Math.PI;
        return (bearing + 360.0) % 360.0;
    }
}

namespace Noise2Quite.Acoustics;

/// <summary>
/// Converts a reported barometric altitude into the height above ground used by the
/// noise model. Single definition for the stations, the debug trace and the footprint.
/// </summary>
public static class AircraftHeight
{
    /// <summary>Height assumed when the aircraft reports no altitude (m above ground).</summary>
    public const double Default_m = 300.0;

    /// <summary>
    /// Lowest height for an airborne aircraft (m). Pressure and rounding errors can
    /// otherwise put it below the ground on short final. Also used for a takeoff roll.
    /// </summary>
    public const double Min_m = 10.0;

    private const double StandardPressure_hPa = 1013.25;
    private const double MetresPerHPa         = 8.32;   // ≈ 27.3 ft/hPa near sea level
    private const double MaxCorrection_m      = 300.0;  // guards against bad METAR data

    /// <param name="baroAltitude_m">Pressure altitude (ref. 1013.25 hPa), or null.</param>
    /// <param name="qnh_hPa">Local QNH, or null for no correction.</param>
    /// <param name="groundElevation_m">
    ///   Airport elevation above sea level. Terrain around the airport is taken as flat.
    /// </param>
    public static double AboveGround_m(double? baroAltitude_m, double? qnh_hPa, double groundElevation_m)
    {
        if (baroAltitude_m is not { } altitude) return Default_m;

        var correction = qnh_hPa is > 0
            ? Math.Clamp((qnh_hPa.Value - StandardPressure_hPa) * MetresPerHPa, -MaxCorrection_m, MaxCorrection_m)
            : 0.0;
        return Math.Max(altitude + correction - groundElevation_m, Min_m);
    }
}

namespace Noise2Quite.Acoustics;

/// <summary>
/// Height above ground used by the noise model. Single definition for the stations, the
/// debug trace and the footprint.
/// </summary>
public static class AircraftHeight
{
    /// <summary>
    /// Lowest height for an airborne aircraft (m). Pressure and rounding errors can
    /// otherwise put it below the ground on short final. Also used for a takeoff roll.
    /// </summary>
    public const double Min_m = 10.0;

    private const double StandardPressure_hPa = 1013.25;
    private const double MetresPerHPa         = 8.32;   // ≈ 27.3 ft/hPa near sea level
    private const double MaxCorrection_m      = 300.0;  // guards against bad METAR data

    /// <param name="altitude_m">Altitude above sea level.</param>
    /// <param name="groundElevation_m">
    ///   Elevation of the nearest airport: the height from which the thrust and the phase of flight are deduced.
    /// </param>
    public static double AboveGround_m(double altitude_m, double groundElevation_m)
        => Math.Max(altitude_m - groundElevation_m, Min_m);

    /// <summary>Height above a station, whose ground is not that of the airport.</summary>
    /// <param name="height_m">Height above the airport.</param>
    public static double AboveStation_m(double height_m, double airport_m, double station_m)
        => Math.Max(height_m + airport_m - station_m, Min_m);

    /// <summary>
    /// What to add to a pressure altitude (ref. 1013.25 hPa) to get an altitude above sea
    /// level. Zero when the QNH is unknown.
    /// </summary>
    public static double PressureCorrection_m(double? qnh_hPa)
        => qnh_hPa is > 0
            ? Math.Clamp((qnh_hPa.Value - StandardPressure_hPa) * MetresPerHPa, -MaxCorrection_m, MaxCorrection_m)
            : 0.0;
}

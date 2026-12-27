namespace Noise2Quite.Acoustics;

/// <summary>
/// Source levels for an aircraft whose type has no certified level. Same formalism as the
/// known types, so that both can be added up.
/// </summary>
public static class FallbackNoiseReference
{
    // Medians of noise_raw.csv for the matching rows.

    /// <summary>Jets from 35 to 136 t. Also used when nothing is known: most airliners are in this class.</summary>
    public static readonly AircraftNoiseReference NarrowBody = Of("Default: narrow-body jet", 84.3, 92.6, 95.6, 70);

    /// <summary>Jets of 136 t and more.</summary>
    public static readonly AircraftNoiseReference WideBody = Of("Default: wide-body jet", 89.5, 96.0, 98.5, 227);

    /// <summary>Heavy propeller aircraft. Also used for helicopters, by assumption.</summary>
    public static readonly AircraftNoiseReference Turboprop = Of("Default: turboprop", 82.5, 86.0, 94.2, 20, propeller: true);

    /// <summary>
    /// Gliders, microlights, electric aircraft. They are not certified in EPNdB, so this is an assumption:
    /// about 14 dB below a turboprop at full power. The other light aircraft have tables, see
    /// <see cref="AnpAircraft.ForLight"/>.
    /// </summary>
    public static readonly AircraftNoiseReference Light = Of("Default: light aircraft", 72.0, 72.0, 78.0, 1.2, propeller: true);

    // ICAO designators for whole families, which have no class: balloon, glider, microlight,
    // parachute, drone, autogyro, ultralight helicopter, airship.
    private static readonly HashSet<string> LightFamilies = new(StringComparer.OrdinalIgnoreCase)
        { "BALL", "GLID", "ULAC", "PARA", "DRON", "GYRO", "UHEL", "SHIP" };

    /// <param name="icaoClass">
    ///   ICAO aircraft description, such as L2J: airframe, number of engines, engine type
    ///   (J = jet, T = turbine propeller, P = piston, E = electric). Null when unknown.
    /// </param>
    /// <param name="designator">ICAO type designator, such as C172 or GLID.</param>
    public static AircraftNoiseReference For(string? icaoClass, string? designator = null)
    {
        if (IsVeryLight(designator)) return Light;
        if (icaoClass is not { Length: 3 }) return NarrowBody;
        return char.ToUpperInvariant(icaoClass[2]) switch
        {
            'P' or 'E' => Light,
            'T'        => Turboprop,
            'J' when icaoClass[1] >= '4' => WideBody,
            _          => NarrowBody,
        };
    }

    /// <summary>Whether a designator stands for a whole family of very light aircraft, such as GLID.</summary>
    public static bool IsVeryLight(string? designator) => designator is not null && LightFamilies.Contains(designator.Trim());

    /// <summary>Whether an ICAO aircraft description, such as L2T, is not the one of a jet.</summary>
    public static bool IsPropeller(string? icaoClass)
        => icaoClass is { Length: 3 } && char.ToUpperInvariant(icaoClass[2]) is 'T' or 'P' or 'E';

    private static AircraftNoiseReference Of(string name, double takeoff, double sideline, double approach, double mtow,
        bool propeller = false)
        => new()
        {
            AircraftType = name, TakeOff_EPNdB = takeoff, Sideline_EPNdB = sideline,
            Approach_EPNdB = approach, MaxMtow_Tons = mtow, IsPropeller = propeller,
        };
}

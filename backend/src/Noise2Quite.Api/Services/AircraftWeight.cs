using System.Collections.Frozen;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Tells the aircraft that weigh less than <see cref="Limit_t"/> at takeoff: they are not compared with the published
/// routes. The weight comes from the noise certificate of the type. A type without one is found in the lists below, else
/// judged by its size: a propeller aircraft or a helicopter is light unless listed, a jet is not.
/// </summary>
public static class AircraftWeight
{
    public const double Limit_t = 10;

    // Maximum takeoff weight of 10 t or more, although propeller aircraft and helicopters of their class are mostly lighter.
    private static readonly FrozenSet<string> Heavy = Set(
        // Two turboprops, amphibians and tiltrotors
        "AN24 AN26 AN30 AN32 AT43 AT44 AT45 AT46 AT72 AT73 AT75 AT76 ATP A140 A748 ATLA C160 C2 C27J C295 CL2T CN35 CVLT D328 DC3T DHC5 DH8A DH8B DH8C DH8D " +
        "E120 E2 F27 F50 G159 G222 I114 JS41 MA60 N260 S2T SB20 SF34 SH33 SH36 V22 AG60 " +
        // Old piston aircraft
        "A1 A20 B25 B26 C119 C123 C46 C82 CAT CL2P CVLP DC3 DC3S DHC4 IL14 JU52 M404 MOSQ P2 S2P TCAT " +
        // Helicopters
        "EC25 EH10 FREL H46 H47 H53 H53S H60 H64 KA27 MI6 MI8 MI14 MI24 MI26 MI38 NH90 S61R S64 S65C S92");

    // Less than 10 t, although jets, and aircraft with three engines or more, are mostly heavier.
    private static readonly FrozenSet<string> Light = Set(
        // Business jets
        "BE4W C25M C500 C501 C55B E50P EA50 GSPN HDJT JCOM LJ23 LJ24 LJ25 LJ28 LJ40 LJ70 LJ75 MS76 MU30 PRM1 S601 SF50 SJ30 WW23 " +
        // Military trainers and old fighters
        "A37 AJET BD5J BT7 CL41 DJET F86 FOUG G2GL GNAT HAWK JPRO L159 L29 L39 M326 M339 M345 M346 MG15 MG17 S211 SB05 STRK T2 T33 T37 T38 TS11 VAMP " +
        // Three or four small propellers
        "DHA3 HERN SM60 TRIM TRIS TRMA " +
        // Not in the classes
        "BALL GLID GYRO SHIP ULAC");

    private static FrozenSet<string> Set(string types) => types.Split(' ').ToFrozenSet(StringComparer.OrdinalIgnoreCase);

    /// <param name="typecode">ICAO type designator, such as PC12.</param>
    /// <param name="icaoClass">ICAO description, such as L1T: airframe, engines, engine type.</param>
    /// <param name="mtow_t">Greatest maximum takeoff weight of the type. Null when it has no noise certificate.</param>
    /// <returns>False when nothing is known of the aircraft: it is not left out by a guess.</returns>
    public static bool IsLight(string? typecode, string? icaoClass, double? mtow_t)
    {
        if (mtow_t is { } weight) return weight < Limit_t;
        if (typecode is not null && Heavy.Contains(typecode)) return false;
        if (typecode is not null && Light.Contains(typecode)) return true;
        if (icaoClass is not { Length: 3 }) return false;
        return icaoClass[0] is 'H' or 'G' || icaoClass[1] is '1' or '2' && icaoClass[2] is 'P' or 'T' or 'E';
    }
}

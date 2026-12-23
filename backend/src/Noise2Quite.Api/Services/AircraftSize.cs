using System.Collections.Frozen;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Picture of an aircraft, from its type first and then from its weight. Weight alone is not
/// enough: a Global 6000 (45 t) is heavier than a CRJ-200 (24 t), and few military aircraft have
/// a noise certificate, which is where the weights come from.
/// </summary>
public static class AircraftSize
{
    /// <summary>Same limit as the heavy wake category.</summary>
    public const double WideBody_t = 136;

    /// <summary>Between the largest business jet (Global 7500, 52 t) and the Boeing 717 (55 t).</summary>
    public const double NarrowBody_t = 54;

    /// <summary>A propeller aircraft above this is an airliner or a freighter (CS-23 ends here).</summary>
    public const double LargePropeller_t = 8.6;

    // Only what the class and the weight would get wrong.
    private static readonly FrozenDictionary<string, TrafficKind> ByType = new (TrafficKind Kind, string Types)[]
    {
        (TrafficKind.RegionalJet,
            "E135 E145 E45X E170 E75L E75S E190 E195 E290 E295 CRJ1 CRJ2 CRJ7 CRJ9 CRJX J328 F28 F70 F100 " +
            "B461 B462 B463 RJ70 RJ85 RJ1H AJ27 SU95 A148 A158 AN72 YK40"),
        (TrafficKind.NarrowBody,
            "B37M P8 E737 B721 DC91 DC92 DC93 DC94 DC95 BA11 T134 T154 T204 YK42 C919 MC23"),
        (TrafficKind.WideBody, "B779 B767 E767 L101 KC2"),
        (TrafficKind.QuadJet, "Y20"),
        (TrafficKind.BusinessJet, "G450 G550 G650 GA7C GL6T CL61 CL64 F2EX F2LX F9EX H900 L29A L29B"),
        (TrafficKind.Fighter,
            "EUFI TOR RFAL MIR2 F15 F16 F18 F18H F18S F22 F35 VF35 F4 F5 A6 A10 AJET JAGR CNBR BUC METR " +
            "M346 MG29 SU25 SU27 S3 T2 T37 T38 A37 FOUG SB05"),
        (TrafficKind.LargePropeller,
            "AT44 AT46 F27 AN24 AN30 AN32 C160 CVLT A748 MA60 G222 C2 E2 ATLA V22"),
    }
    .SelectMany(g => g.Types.Split(' ').Select(t => (Type: t, g.Kind)))
    .ToFrozenDictionary(x => x.Type, x => x.Kind, StringComparer.OrdinalIgnoreCase);

    /// <param name="typecode">ICAO type designator, such as B738.</param>
    /// <param name="icaoClass">ICAO description, such as L2J: airframe, engines, engine type.</param>
    /// <param name="mtow_t">Maximum takeoff weight. Null when the type has no noise certificate.</param>
    /// <param name="category">ADS-B emitter category, which is a weight class for aeroplanes.</param>
    public static TrafficKind Of(string? typecode, string? icaoClass, double? mtow_t, string? category)
    {
        if (typecode is not null && ByType.TryGetValue(typecode, out var kind)) return kind;

        var engines = icaoClass is { Length: 3 } c && char.IsAsciiDigit(c[1]) ? c[1] - '0' : 0;
        if (icaoClass is { Length: 3 } && icaoClass[2] is 'P' or 'T' or 'E')
            return engines >= 4                   ? TrafficKind.QuadPropeller
                 : engines <= 1                   ? TrafficKind.LightPropeller
                 : mtow_t >= LargePropeller_t     ? TrafficKind.LargePropeller
                 : category is "A3" or "A4"       ? TrafficKind.LargePropeller
                 : TrafficKind.TwinPropeller;

        if (mtow_t is { } weight)
            return weight >= WideBody_t   ? (engines >= 4 ? TrafficKind.QuadJet : TrafficKind.WideBody)
                 : weight >= NarrowBody_t ? TrafficKind.NarrowBody
                 : TrafficKind.BusinessJet;

        if (engines >= 4) return TrafficKind.QuadJet;
        switch (category)
        {
            case "A5":         return TrafficKind.WideBody;
            case "A3" or "A4": return TrafficKind.NarrowBody;
            case "A6":         return TrafficKind.Fighter;
        }

        // Every airliner has a certificate or is listed: what remains is military with one engine,
        // else a business jet.
        return engines == 1                    ? TrafficKind.Fighter
             : engines > 1 || category == "A2" ? TrafficKind.BusinessJet
             : category is "A1" or "B4"        ? TrafficKind.LightPropeller
             : TrafficKind.Jet;
    }
}

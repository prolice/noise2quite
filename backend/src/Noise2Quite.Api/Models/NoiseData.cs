namespace Noise2Quite.Api.Models;

/// <summary>
/// One aggregated noise certification record for a given aircraft type.
/// Values are the average of all matching rows in noise_raw.csv
/// (multiple rows exist per type because each MTOW variant is certified separately).
/// All noise levels are in EPNdB (Effective Perceived Noise decibels).
/// </summary>
public sealed record NoiseDataResponse(
    /// <summary>Exact type key found in the database (may differ from the queried string).</summary>
    string          MatchedType,

    /// <summary>Manufacturer name.</summary>
    string          Manufacturer,

    /// <summary>Full model name.</summary>
    string          Model,

    /// <summary>Whether this is an exact match or a fuzzy (nearest) match.</summary>
    bool            IsExactMatch,

    /// <summary>
    /// Edit-distance score between the queried type and the matched type.
    /// 0 = identical, higher = more different.
    /// </summary>
    int             MatchScore,

    /// <summary>Average take-off noise level across all certified MTOW variants (EPNdB).</summary>
    double          AvgTakeoffEpndb,

    /// <summary>Average sideline noise level (EPNdB).</summary>
    double          AvgSidelineEpndb,

    /// <summary>Average approach noise level (EPNdB).</summary>
    double          AvgApproachEpndb,

    /// <summary>Maximum MTOW found for this type (tonnes).</summary>
    double          MaxMtowTonnes,

    /// <summary>Number of certification rows averaged.</summary>
    int             SampleCount,

    /// <summary>Certification source label (e.g. "MAdB_JETS_20251009_").</summary>
    string          CertSource
);


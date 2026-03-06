namespace Noise2Quite.Acoustics;

// ─── Ground absorption model ──────────────────────────────────────────────────
//
//  PHYSICS RATIONALE
//  ──────────────────
//  Ground absorption depends on two competing effects:
//
//  1. Near-field: ground effect is WEAK right under/near the aircraft.
//     Sound arrives at the receiver at near-grazing angles only for large
//     horizontal distances.  For small distances, the direct path dominates and
//     the reflection path is nearly coherent with it.
//
//  2. Far-field / low altitude: ground absorption increases with horizontal
//     distance (more boundary-layer interaction) and with lower altitude (shorter
//     direct-to-reflected path difference → more destructive interference for
//     soft ground).
//
//  MODEL FORMULA (broadband approximation)
//  ────────────────────────────────────────
//  A_ground(d, h) = w(d) · Amax(h) · log10(1 + d / d_scale)
//
//  where:
//    w(d)    = 1 − exp(−d / d0)          ramp weight [0→1], near-zero for small d
//    Amax(h) = Amax0 · clamp01((h_ref / max(h, h_min))^p)
//              altitude-dependent strength, saturates to avoid blow-up near ground
//    d_scale = 1000 m (log-scale distance reference)
//    d0      = ramp transition distance (configurable, default 600 m)
//    Amax0   = max attenuation at sea level (configurable, default 9 dB)
//    h_ref   = reference altitude (default 1000 m ≈ 3 281 ft)
//    h_min   = minimum altitude floor (default 50 m) prevents over-attenuation
//    p       = altitude exponent (default 0.8)
//
//  PROPERTIES
//  ─────────────
//  • A_ground(0, h)  ≈ 0 dB  (w(0) = 0 → no attenuation right at source projection)
//  • A_ground increases with d (log10 growth, bounded)
//  • Lower altitude → higher Amax(h) → stronger attenuation in far field
//  • At very high altitude Amax(h) → 0 → ground absorption negligible (physically correct)
//
// ─────────────────────────────────────────────────────────────────────────────

/// <summary>
/// Ramped ground-absorption model (distance × altitude dependent, broadband).
///
/// Replaces the old <see cref="AircraftNoiseModel.GroundEffect_dB"/> call for the
/// footprint pipeline.  The legacy <see cref="AircraftNoiseModel.GroundEffect_dB"/>
/// is retained for backward compatibility with the virtual-noise-computer path.
///
/// Constants are configurable via <see cref="GroundAbsorptionConfig"/>.
/// </summary>
public static class GroundAbsorptionModel
{
    // ── Default configuration constants ──────────────────────────────────────

    /// <summary>
    /// Ramp transition distance (metres).
    /// w(d) = 1 − exp(−d/d0).  At d = d0 the weight is ≈ 0.63.
    /// Default: 600 m — ground absorption becomes significant beyond this range.
    /// </summary>
    public const double Default_D0_m = 600.0;

    /// <summary>
    /// Maximum broadband ground attenuation at sea level (dB).
    /// Scaled down by altitude via Amax(h).
    /// Default: 9 dB — representative of moderately soft ground (grassland).
    /// </summary>
    public const double Default_Amax0_dB = 9.0;

    /// <summary>
    /// Reference altitude for Amax(h) formula (metres).
    /// At h = h_ref the attenuation equals Amax0; above it decreases.
    /// Default: 1000 m (≈ 3 281 ft).
    /// </summary>
    public const double Default_HRef_m = 1_000.0;

    /// <summary>
    /// Minimum altitude floor in Amax(h) denominator (metres).
    /// Prevents blow-up as h → 0.
    /// Default: 50 m.
    /// </summary>
    public const double Default_HMin_m = 50.0;

    /// <summary>
    /// Altitude exponent p in Amax(h) = Amax0 · (h_ref / max(h, h_min))^p.
    /// p &lt; 1 → sub-linear (slow rise as altitude decreases).
    /// p = 1 → linear.
    /// Default: 0.8.
    /// </summary>
    public const double Default_P = 0.8;

    /// <summary>
    /// Distance log-scale reference (metres) for the log10(1 + d / d_scale) term.
    /// Default: 1 000 m.
    /// </summary>
    public const double Default_DScale_m = 1_000.0;

    // ── Core formula ──────────────────────────────────────────────────────────

    /// <summary>
    /// Computes ground absorption (dB) at horizontal distance <paramref name="dMeters"/>
    /// from the aircraft and aircraft altitude <paramref name="altitudeMeters"/>.
    ///
    /// The result is always ≥ 0 (absorption, not gain).
    /// </summary>
    /// <param name="dMeters">Horizontal ground distance from aircraft (metres, ≥ 0).</param>
    /// <param name="altitudeMeters">Aircraft altitude above ground (metres, ≥ 0).</param>
    /// <param name="cfg">Configuration constants (null → use defaults).</param>
    /// <returns>Ground attenuation in dB (non-negative).</returns>
    public static double ComputeAttenuationDb(
        double              dMeters,
        double              altitudeMeters,
        GroundAbsorptionConfig? cfg = null)
    {
        var d0      = cfg?.D0_m      ?? Default_D0_m;
        var amax0   = cfg?.Amax0_dB  ?? Default_Amax0_dB;
        var hRef    = cfg?.HRef_m    ?? Default_HRef_m;
        var hMin    = cfg?.HMin_m    ?? Default_HMin_m;
        var p       = cfg?.P         ?? Default_P;
        var dScale  = cfg?.DScale_m  ?? Default_DScale_m;

        d0     = Math.Max(d0,    1.0);
        hRef   = Math.Max(hRef,  1.0);
        hMin   = Math.Max(hMin,  1.0);
        dScale = Math.Max(dScale, 1.0);

        dMeters       = Math.Max(dMeters,       0.0);
        altitudeMeters = Math.Max(altitudeMeters, 0.0);

        // ── Ramp weight: near-zero at small distances ──────────────────────
        var w = 1.0 - Math.Exp(-dMeters / d0);

        // ── Altitude factor: higher altitude → less ground effect ──────────
        var hEff  = Math.Max(altitudeMeters, hMin);
        var ratio = hRef / hEff;
        var kh    = Math.Clamp(Math.Pow(ratio, p), 0.0, 1.0);
        var amax  = amax0 * kh;

        // ── Distance growth: log10 ramp (bounded) ─────────────────────────
        var logGrowth = Math.Log10(1.0 + dMeters / dScale);

        var attenuation = w * amax * logGrowth;
        return Math.Max(0.0, attenuation);
    }

    /// <summary>
    /// Debug-mode sample: returns attenuation at a set of reference distances
    /// (100 m, 500 m, 1 000 m, 3 000 m, 8 000 m) for the given altitude and config.
    /// </summary>
    public static GroundAbsorptionSamples SampleAtDistances(
        double altitudeMeters,
        GroundAbsorptionConfig? cfg = null)
        => new(
            At100m:  ComputeAttenuationDb(100.0,    altitudeMeters, cfg),
            At500m:  ComputeAttenuationDb(500.0,    altitudeMeters, cfg),
            At1000m: ComputeAttenuationDb(1_000.0,  altitudeMeters, cfg),
            At3000m: ComputeAttenuationDb(3_000.0,  altitudeMeters, cfg),
            At8000m: ComputeAttenuationDb(8_000.0,  altitudeMeters, cfg)
        );
}

// ─── Configuration ─────────────────────────────────────────────────────────────

/// <summary>
/// Configuration for <see cref="GroundAbsorptionModel"/>.
/// Can be bound from appsettings.json section "Acoustics:GroundAbsorption".
/// </summary>
public sealed class GroundAbsorptionConfig
{
    /// <inheritdoc cref="GroundAbsorptionModel.Default_D0_m"/>
    public double D0_m     { get; init; } = GroundAbsorptionModel.Default_D0_m;

    /// <inheritdoc cref="GroundAbsorptionModel.Default_Amax0_dB"/>
    public double Amax0_dB { get; init; } = GroundAbsorptionModel.Default_Amax0_dB;

    /// <inheritdoc cref="GroundAbsorptionModel.Default_HRef_m"/>
    public double HRef_m   { get; init; } = GroundAbsorptionModel.Default_HRef_m;

    /// <inheritdoc cref="GroundAbsorptionModel.Default_HMin_m"/>
    public double HMin_m   { get; init; } = GroundAbsorptionModel.Default_HMin_m;

    /// <inheritdoc cref="GroundAbsorptionModel.Default_P"/>
    public double P        { get; init; } = GroundAbsorptionModel.Default_P;

    /// <inheritdoc cref="GroundAbsorptionModel.Default_DScale_m"/>
    public double DScale_m { get; init; } = GroundAbsorptionModel.Default_DScale_m;
}

// ─── Debug sample record ───────────────────────────────────────────────────────

/// <summary>
/// Snapshot of ground absorption at five reference distances for debug reporting.
/// </summary>
public sealed record GroundAbsorptionSamples(
    double At100m,
    double At500m,
    double At1000m,
    double At3000m,
    double At8000m
);


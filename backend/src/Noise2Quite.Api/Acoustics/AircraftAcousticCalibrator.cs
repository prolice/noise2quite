namespace Noise2Quite.Acoustics;

// ═══════════════════════════════════════════════════════════════════════════════
//  ACOUSTIC ENGINEERING NOTES — read before modifying
// ═══════════════════════════════════════════════════════════════════════════════
//
//  THREE DISTINCT QUANTITIES
//  ─────────────────────────
//
//  1. Lw  — Sound Power Level  (dB re 1 pW, or dB re 10⁻¹² W)
//     Source property. Describes the total acoustic power emitted by the aircraft
//     (engines + airframe) in all directions. Independent of distance and receiver.
//     Typical commercial jet: 155–175 dB re 1 pW during takeoff.
//
//  2. Lp  — Sound Pressure Level  (dB re 20 µPa)
//     Receiver property. What a microphone actually measures at a given position.
//     For a point source at distance r (free-field spherical spreading):
//       Lp = Lw − 20·log10(r) − 11   [dB]
//     The "−11" comes from 10·log10(4π) ≈ 10.99 dB.
//
//  3. EPNL — Effective Perceived Noise Level  (EPNdB)
//     Receiver property. ICAO Annex 16 metric at a certification microphone.
//     Defined as the time-integral of perceived noise level (PNL), with tone
//     corrections and a 10-dB-duration correction:
//       EPNL = PNLM + 10·log10(∫ 10^(PN(t)/10) dt / d₀)  − C_tone
//     where d₀ = 10 s (reference duration, ICAO Annex 16 §A.1).
//     EPNL ≈ Lp + duration_correction + weighting_correction
//     Empirically, EPNL ≈ Lp_peak + 10–15 dB for a typical flyover.
//     This is a RECEIVER-SIDE, TIME-INTEGRATED, PERCEPTUAL metric.
//     It CANNOT be used directly as Lw.
//
//  ICAO ANNEX 16 CERTIFICATION GEOMETRY (ICAO Doc 9501 / Annex 16, Chapter 3)
//  ─────────────────────────────────────────────────────────────────────────────
//
//  Three microphone positions define the certification points:
//
//  a) TAKEOFF (flyover) microphone
//     On runway extended centreline, 6 500 m from start-of-roll.
//     Aircraft altitude at that point ≈ 300–450 m for typical jets
//     (depends on thrust cutback procedure; we use 400 m as nominal).
//     Slant distance from aircraft ground track to microphone ≈ 400 m
//     (vertical distance only when aircraft is directly overhead).
//     We model this as r_to = 450 m (rounded slant).
//
//  b) SIDELINE (lateral) microphone
//     Parallel to runway, 450 m from runway centreline.
//     Maximum noise during takeoff roll and initial climb.
//     Aircraft is on ground or at very low altitude (< 50 m effectively).
//     Slant distance ≈ √(450² + alt²) ≈ 450–460 m → we use r_sl = 450 m.
//
//  c) APPROACH microphone
//     On extended runway centreline, 2 000 m before threshold.
//     Aircraft on a 3° ILS glideslope → altitude = 2000·tan(3°) ≈ 120 m.
//     Slant distance from aircraft to microphone ≈ √(2000² + 120²) ≈ 2 004 m
//     → we approximate r_ap = 2 000 m (the ground distance dominates).
//
//  EPNdB → Lp_peak CORRECTION
//  ────────────────────────────
//  EPNL includes a time-integration bonus relative to the instantaneous peak Lp.
//  For a typical commercial flyover at 200–300 kt the aircraft is overhead for
//  roughly 10–15 seconds, giving a duration correction of approximately:
//    EPNL ≈ Lp_peak + D_corr
//  where D_corr ≈ +10 to +13 dB (we use +13 dB as a conservative mid-point
//  consistent with ICAO Annex 16 data for Chapter-3/Chapter-14 aircraft).
//  This correction must be SUBTRACTED when recovering Lp from EPNL.
//
//  EPNdB → PNdB WEIGHTING CORRECTION
//  ────────────────────────────────────
//  EPNL uses Perceived Noise level (PNdB), which is roughly A-weighting + 13 dB
//  at typical aircraft noise spectra (mid-frequency dominated).
//  PNdB ≈ LpA + 13 dB  (empirical, ±2 dB for modern turbofan spectra)
//  Therefore EPNL ≈ LpA_peak + 13 + D_corr
//  → LpA_peak ≈ EPNL − 13 − D_corr
//  → Lp_broadband ≈ LpA_peak + 3  (rough A→broadband inversion, ±3 dB)
//
//  COMBINED EPNdB → Lp_peak_broadband OFFSET
//  ───────────────────────────────────────────
//  Lp_peak_broadband ≈ EPNL − ΔW − D_corr + ΔSpec
//  where:
//    ΔW    = PNdB weighting vs broadband:  13 dB
//    D_corr= duration correction:          13 dB (conservative)
//    ΔSpec = A→broadband spectral:         +3 dB
//  → Lp_peak ≈ EPNL − 23 dB   (we use −23 as the default EpndbToLp offset)
//
//  Lp → Lw BACK-CALCULATION (per-phase)
//  ──────────────────────────────────────
//  From free-field point source:  Lp = Lw − 20·log10(r) − 11
//  Rearranged:                    Lw = Lp + 20·log10(r) + 11
//
//  Phase       r (m)    20·log10(r)+11   Net Lw offset from Lp
//  ─────────────────────────────────────────────────────────────
//  Takeoff     450      65.1             +65.1
//  Sideline    450      65.1             +65.1
//  Approach   2000      77.0             +77.0
//
//  TOTAL EPNdB → Lw OFFSETS (per phase)
//  ──────────────────────────────────────
//  Lw = EPNL − 23 + (20·log10(r) + 11)
//
//  Phase       r (m)    EpndbToLw offset
//  ──────────────────────────────────────
//  Takeoff     450      −23 + 65.1 = +42.1  → rounded to +42
//  Sideline    450      −23 + 65.1 = +42.1  → rounded to +42
//  Approach   2000      −23 + 77.0 = +54.0  → rounded to +54
//
//  MTOW SCALING
//  ─────────────
//  Aircraft noise scales with thrust, and thrust scales roughly with MTOW^0.7
//  (from engine SFC and bypass ratio trends — ICAO CAEP/SIG-I data).
//  In dB:
//    ΔLw_MTOW = k · log10(W / W_ref)
//  where k ≈ 10·0.7·2 = 14 for turbofan engines (factor 2 = power-to-sound efficiency).
//  More practically, published regression studies (Ollerhead 1992, ECAC Doc.29)
//  use k = 10–15 dB per decade of weight.  We adopt k = 13 as a conservative
//  first-order estimate valid for large commercial turbofan aircraft.
//
//  The MTOW scaling applies differently by phase:
//    Takeoff  : full effect  (k = 13) — thrust-dominated
//    Sideline : full effect  (k = 13) — same takeoff thrust
//    Approach : reduced effect (k = 8) — thrust set to idle/approach power,
//               airframe noise dominates, weight matters less
//
//  W_ref is set to the ACTUAL MaxMtow_Tons of the reference aircraft from the
//  certification database, so ΔLw_MTOW = 0 when the snapshot weight equals the
//  reference weight (no correction needed — the table values already embed it).
//  The scaling is used ONLY when a different actual MTOW is supplied.
//
//  IMPORTANT LIMITATIONS
//  ─────────────────────
//  •  The certification geometry assumes a specific flight procedure
//     (thrust cutback, climb gradient, ILS glideslope).
//     In practice the actual aircraft trajectory can deviate substantially.
//  •  EPNdB integrates perceived noise over the whole flyover event.
//     Using it to derive an INSTANTANEOUS Lw introduces a fundamental
//     approximation — the D_corr term is event-specific.
//  •  Directivity is NOT captured in a single Lw value.  The propagation model
//     adds directivity on top of Lw, which partially compensates.
//  •  Tone corrections (ΔC) embedded in EPNdB can be +2–5 dB for some aircraft.
//     We absorb this into ΔW (broadband → perceived weighting) without explicit
//     separation — acceptable at this accuracy level.
//  •  This model provides a first-order approximation (±5–8 dB) suitable for
//     relative comparisons and community noise index computation.
//     It is NOT a certified computation.
// ═══════════════════════════════════════════════════════════════════════════════

/// <summary>
/// Converts ICAO Annex 16 EPNdB certification data into the Lw_dB source
/// parameters consumed by <see cref="AircraftNoiseModel"/>.
///
/// See the engineering notes at the top of this file for the full acoustic
/// derivation.  All offsets are expressed in dB and are additive to EPNdB.
/// </summary>
public static class AircraftAcousticCalibrator
{
    // ── Per-phase geometry constants ─────────────────────────────────────────

    /// <summary>
    /// ICAO takeoff microphone: 6 500 m from start-of-roll on centreline.
    /// Nominal aircraft altitude at that point: 400 m (post-cutback).
    /// Nominal slant distance: √(0² + 400²) = 400 m vertically;
    /// we use 450 m to account for slight horizontal offset and path curvature.
    /// </summary>
    public const double TakeoffRef_m = 450.0;

    /// <summary>
    /// ICAO sideline microphone: 450 m lateral offset from runway centreline.
    /// Aircraft is at low altitude during max-noise instant.
    /// Slant distance ≈ 450 m (altitude negligible at this distance).
    /// </summary>
    public const double SidelineRef_m = 450.0;

    /// <summary>
    /// ICAO approach microphone: 2 000 m before runway threshold on centreline.
    /// Aircraft on 3° ILS glideslope → altitude ≈ 120 m.
    /// Slant distance ≈ √(2000² + 120²) ≈ 2 004 m → rounded to 2 000 m.
    /// </summary>
    public const double ApproachRef_m = 2_000.0;

    // ── Acoustic conversion offsets ───────────────────────────────────────────

    /// <summary>
    /// EPNdB → instantaneous broad-band Lp_peak offset (dB, to be subtracted).
    ///
    /// Breakdown:
    ///   −13 dB  PNdB weighting correction (PNdB ≈ LpA + 13; turbofan spectrum)
    ///   −13 dB  EPNL duration correction  (10-s reference, typical 10–15 s flyover)
    ///   + 3 dB  A-weighting → broadband spectral inversion
    ///   ────────
    ///   −23 dB  total  (EPNL − 23 ≈ Lp_peak_broadband)
    /// </summary>
    public const double EpndbToLpPeak_Offset = -23.0;

    /// <summary>
    /// Lp → Lw spherical-spreading back-calculation: Lw = Lp + 20·log10(r) + 11.
    /// Pre-computed for each certification distance.
    ///
    ///   Takeoff/Sideline (r = 450 m): 20·log10(450) + 11 ≈ 65.1 dB → +65
    ///   Approach         (r = 2000 m): 20·log10(2000)+ 11 ≈ 77.0 dB → +77
    /// </summary>
    public static double SpreadingOffset_dB(double refDistance_m)
        => 20.0 * Math.Log10(Math.Max(refDistance_m, 1.0)) + 11.0;

    /// <summary>
    /// Combined EPNdB → Lw offset for a given certification phase.
    ///   Lw = EPNdB + EpndbToLpPeak_Offset + SpreadingOffset(r_phase)
    ///
    /// Approximate values:
    ///   Takeoff  : −23 + 65.1 = +42.1 dB
    ///   Sideline : −23 + 65.1 = +42.1 dB
    ///   Approach : −23 + 77.0 = +54.0 dB
    /// </summary>
    public static double EpndbToLw_Offset(CertificationPhase phase)
    {
        var r = phase switch
        {
            CertificationPhase.Sideline => SidelineRef_m,
            CertificationPhase.Approach => ApproachRef_m,
            _                           => TakeoffRef_m,   // Takeoff
        };
        return EpndbToLpPeak_Offset + SpreadingOffset_dB(r);
    }

    // ── MTOW scaling coefficients ─────────────────────────────────────────────

    /// <summary>
    /// dB per decade of MTOW ratio for takeoff and sideline.
    /// Based on thrust ∝ MTOW^0.7, sound power ∝ thrust^2:
    ///   ΔLw = 10 · 0.7 · 2 · log10(W/Wref) ≈ 14·log10(W/Wref)
    /// We use the more conservative published value of 13 dB/decade
    /// (consistent with ECAC Doc.29 Vol.2 regression data).
    /// </summary>
    public const double MtowScaling_Thrust_dBperDecade = 13.0;

    /// <summary>
    /// dB per decade of MTOW ratio for approach.
    /// During approach, thrust is near-idle and airframe noise dominates.
    /// Airframe noise scales roughly as V^5·W^0.5, giving a weight scaling
    /// of ≈ 5 dB/decade.  We use 8 dB/decade as a round number that
    /// accounts for residual thrust variation.
    /// </summary>
    public const double MtowScaling_Approach_dBperDecade = 8.0;

    // ── Main factory ──────────────────────────────────────────────────────────

    /// <summary>
    /// Converts <see cref="AircraftNoiseReference"/> (EPNdB certification data)
    /// into <see cref="AircraftAcousticParameters"/> (Lw_dB source levels for
    /// the propagation model), with optional MTOW weight scaling.
    ///
    /// Algorithm per phase p ∈ {Takeoff, Sideline, Approach}:
    ///
    ///   Step 1 — EPNdB → Lp peak (back-strip the EPNL integration and weighting):
    ///     Lp_peak = EPNdB_p + EpndbToLpPeak_Offset          (−23 dB)
    ///
    ///   Step 2 — Lp peak → Lw (spherical-spreading back-calculation):
    ///     Lw_p = Lp_peak + 20·log10(r_p) + 11
    ///
    ///   Step 3 (optional) — MTOW scaling:
    ///     Lw_p_scaled = Lw_p + k_p · log10(actualMtow / referenceMtow)
    ///     where k_p = 13 dB/dec (takeoff/sideline), 8 dB/dec (approach).
    ///     When actualMtow = MaxMtow_Tons the correction is 0 dB.
    ///
    /// All three Lw values are stored in the returned parameters object;
    /// the caller selects the appropriate one via
    /// <see cref="PhaseSelector.SelectPhase"/>.
    /// </summary>
    /// <param name="reference">Raw certification data from noise_raw.csv.</param>
    /// <param name="directivityMax_dB">Maximum rear-arc directivity (dB). Default 6.</param>
    /// <param name="alpha_dB_per_km">Atmospheric absorption (dB/km). Default 0.5.</param>
    /// <param name="groundAbsCoeff">Ground absorption coefficient [0,1]. Default 0.7.</param>
    /// <param name="actualMtow_tons">
    ///   Actual (or estimated) takeoff weight for this flight (tonnes).
    ///   When null, defaults to <see cref="AircraftNoiseReference.MaxMtow_Tons"/>
    ///   → MTOW scaling term = 0 dB.
    /// </param>
    public static AircraftAcousticParametersV2 FromReference(
        AircraftNoiseReference reference,
        double directivityMax_dB = 6.0,
        double alpha_dB_per_km   = 0.5,
        double groundAbsCoeff    = 0.7,
        double? actualMtow_tons  = null)
    {
        var actual = actualMtow_tons ?? reference.MaxMtow_Tons;
        var wRef   = Math.Max(reference.MaxMtow_Tons, 1.0);  // guard division-by-zero

        return new AircraftAcousticParametersV2
        {
            AircraftType      = reference.AircraftType,
            Lw_TakeOff_dB    = ConvertEpndbToLw(reference.TakeOff_EPNdB,
                                                  CertificationPhase.Takeoff,
                                                  actual, wRef,
                                                  MtowScaling_Thrust_dBperDecade),
            Lw_Sideline_dB   = ConvertEpndbToLw(reference.Sideline_EPNdB,
                                                  CertificationPhase.Sideline,
                                                  actual, wRef,
                                                  MtowScaling_Thrust_dBperDecade),
            Lw_Approach_dB   = ConvertEpndbToLw(reference.Approach_EPNdB,
                                                  CertificationPhase.Approach,
                                                  actual, wRef,
                                                  MtowScaling_Approach_dBperDecade),
            DirectivityMax_dB = directivityMax_dB,
            Alpha_dB_per_m    = alpha_dB_per_km / 1000.0,
            GroundAbsCoeff    = groundAbsCoeff,
            MaxMtow_Tons      = reference.MaxMtow_Tons,
            ActualMtow_Tons   = actual,
        };
    }

    /// <summary>
    /// Selects the most appropriate <see cref="AircraftAcousticParameters"/> for a
    /// given instantaneous aircraft snapshot, using the phase decision logic from
    /// <see cref="PhaseSelector.SelectPhase"/>.
    ///
    /// The returned object has:
    ///   <list type="bullet">
    ///     <item><description>
    ///       <see cref="AircraftAcousticParameters.ComputationMode"/> =
    ///       <see cref="NoiseComputationMode.CalibratedEpnDbMode"/>
    ///     </description></item>
    ///     <item><description>
    ///       <see cref="AircraftAcousticParameters.ReferenceDistance_m"/> set to the
    ///       ICAO certification distance for the selected phase (450 m for takeoff /
    ///       sideline; 2000 m for approach).
    ///     </description></item>
    ///   </list>
    ///
    /// This is the primary entry point for <see cref="VirtualNoiseComputerService"/>.
    /// </summary>
    public static AircraftAcousticParameters SelectAndBuild(
        AircraftAcousticParametersV2 calibrated,
        AircraftSnapshotState        snapshot,
        string                       aircraftId,
        double?                      verticalRate_mps = null)
    {
        var phase = PhaseSelector.SelectPhase(
            snapshot,
            // Use the explicit parameter if provided; fall back to what's in the snapshot.
            verticalRate_mps ?? snapshot.VerticalRate_mps);
        var (lw, r_ref) = phase switch
        {
            CertificationPhase.Approach => (calibrated.Lw_Approach_dB, ApproachRef_m),
            CertificationPhase.Sideline => (calibrated.Lw_Sideline_dB, SidelineRef_m),
            _                           => (calibrated.Lw_TakeOff_dB,  TakeoffRef_m),
        };

        return new AircraftAcousticParameters
        {
            AircraftId          = aircraftId,
            Lw_dB               = lw,
            ComputationMode     = NoiseComputationMode.CalibratedEpnDbMode,
            ReferenceDistance_m = r_ref,
            DirectivityMax_dB   = calibrated.DirectivityMax_dB,
            Alpha_dB_per_m      = calibrated.Alpha_dB_per_m,
            GroundAbsCoeff      = calibrated.GroundAbsCoeff,
        };
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    /// <summary>
    /// Converts an EPNdB value to the source level stored in
    /// <see cref="AircraftAcousticParametersV2"/> for use with
    /// <see cref="NoiseComputationMode.CalibratedEpnDbMode"/>.
    ///
    /// The stored value is <b>Lp at the ICAO reference microphone</b>:
    ///   Lp_ref = EPNdB + EpndbToLpPeak_Offset   (−23 dB)
    ///
    /// This is NOT an absolute Lw.  The spreading formula in
    /// <see cref="NoiseComputationMode.CalibratedEpnDbMode"/> uses
    /// <c>20·log10(d / r_ref)</c>, which equals 0 dB at <c>d = r_ref</c>,
    /// so the model yields <c>Lp = Lp_ref</c> when the receiver is exactly
    /// at the ICAO certification microphone — which is the correct starting point.
    ///
    /// Optional MTOW scaling adjusts for aircraft that are heavier or lighter
    /// than the certification reference weight.
    /// </summary>
    private static double ConvertEpndbToLw(
        double epndb,
        CertificationPhase phase,
        double actualMtow,
        double referenceMtow,
        double kScaling)
    {
        // Step 1: EPNdB → Lp at reference microphone (strip the perceptual
        // and duration corrections; do NOT add the spreading back-calculation
        // because the relative spreading formula handles propagation at runtime).
        var lpRef = epndb + EpndbToLpPeak_Offset;   // −23 dB

        // Step 2 (optional): MTOW scaling (0 when actual == reference)
        if (actualMtow > 0 && referenceMtow > 0 && Math.Abs(actualMtow - referenceMtow) > 0.01)
            lpRef += kScaling * Math.Log10(actualMtow / referenceMtow);

        return lpRef;
    }
}

/// <summary>Identifies one of the three ICAO Annex 16 certification phases.</summary>
public enum CertificationPhase { Takeoff, Sideline, Approach }

/// <summary>
/// Calibrated Lw levels for all three certification phases.
/// Produced by <see cref="AircraftAcousticCalibrator.FromReference"/>.
/// Store this per aircraft type and reuse across snapshots.
/// </summary>
public sealed class AircraftAcousticParametersV2
{
    /// <summary>ICAO type designator.</summary>
    public required string AircraftType      { get; init; }

    /// <summary>Lw derived from the ICAO takeoff EPNdB (dB re 1 pW).</summary>
    public double Lw_TakeOff_dB    { get; init; }

    /// <summary>Lw derived from the ICAO sideline EPNdB (dB re 1 pW).</summary>
    public double Lw_Sideline_dB   { get; init; }

    /// <summary>Lw derived from the ICAO approach EPNdB (dB re 1 pW).</summary>
    public double Lw_Approach_dB   { get; init; }

    /// <summary>Maximum rear-arc directivity gain (dB).</summary>
    public double DirectivityMax_dB { get; init; } = 6.0;

    /// <summary>Atmospheric absorption coefficient (dB/m).</summary>
    public double Alpha_dB_per_m    { get; init; } = 0.0005;

    /// <summary>Ground absorption coefficient [0, 1].</summary>
    public double GroundAbsCoeff    { get; init; } = 0.7;

    /// <summary>Reference MTOW from the certification database (tonnes).</summary>
    public double MaxMtow_Tons      { get; init; }

    /// <summary>
    /// Actual MTOW used for scaling (tonnes).
    /// Equals <see cref="MaxMtow_Tons"/> when no per-flight weight is available.
    /// </summary>
    public double ActualMtow_Tons   { get; init; }
}

/// <summary>
/// Rule-based phase selector.
///
/// Selects which Lw level (takeoff / sideline / approach) to use for a given
/// aircraft snapshot, based on altitude and vertical speed.
///
/// Decision logic (conservative first-order rules):
///
///   ┌────────────────────────────────────────────────────────────────────────┐
///   │  Alt ≤ AltApproachMax (1 500 m) AND VertSpeed &lt; −1 m/s            │
///   │  → APPROACH                                                           │
///   │                                                                        │
///   │  Alt ≤ AltLowThreshold (900 m) AND VertSpeed ≥ +0.5 m/s             │
///   │  → TAKEOFF                                                             │
///   │                                                                        │
///   │  Alt ≤ AltLowThreshold (900 m) AND |VertSpeed| &lt; 0.5 m/s          │
///   │  → SIDELINE (rolling takeoff, level low-altitude flight)              │
///   │                                                                        │
///   │  Alt > AltLowThreshold                                                │
///   │  → SIDELINE (en-route cruise; sideline is the "neutral" phase)        │
///   └────────────────────────────────────────────────────────────────────────┘
///
/// Note: ADS-B vertical rate is not always reliable; altitude thresholds alone
/// give a robust approximation for community noise estimation.
/// </summary>
public static class PhaseSelector
{
    /// <summary>Maximum altitude to classify as approach (metres AGL, approximated as MSL here). Default: 1 500 m.</summary>
    public const double AltApproachMax_m  = 1_500.0;

    /// <summary>Maximum altitude to classify as takeoff / sideline. Default: 900 m.</summary>
    public const double AltLowThreshold_m = 900.0;

    /// <summary>
    /// Minimum downward vertical speed to classify as approach (m/s, positive = down).
    /// ADS-B vertical rate in m/s; negative = climbing, positive = descending.
    /// We use signed convention: &lt; −0.5 m/s = descending.
    /// </summary>
    public const double DescentRateThreshold_mps = -0.5;

    /// <summary>
    /// Selects <see cref="CertificationPhase"/> for an instantaneous ADS-B snapshot.
    /// </summary>
    /// <param name="snapshot">Aircraft kinematic state from ADS-B.</param>
    /// <param name="verticalRate_mps">
    ///   Vertical rate in m/s (positive = climbing, negative = descending).
    ///   Pass null when not available — falls back to altitude-only logic.
    /// </param>
    public static CertificationPhase SelectPhase(
        AircraftSnapshotState snapshot,
        double? verticalRate_mps = null)
    {
        var alt = snapshot.Alt_m;
        var vz  = verticalRate_mps;

        // ── Approach: low altitude AND descending ─────────────────────────
        if (alt <= AltApproachMax_m && vz.HasValue && vz.Value < DescentRateThreshold_mps)
            return CertificationPhase.Approach;

        // ── Approach altitude only (no vertical rate available) ───────────
        // Use a tighter altitude gate to avoid misclassifying level flight
        if (alt <= 600.0 && !vz.HasValue)
            return CertificationPhase.Approach;

        // ── Takeoff: low altitude AND climbing ────────────────────────────
        if (alt <= AltLowThreshold_m && vz.HasValue && vz.Value > 0.5)
            return CertificationPhase.Takeoff;

        // ── Takeoff altitude only (no vertical rate) ─────────────────────
        if (alt <= AltLowThreshold_m && !vz.HasValue)
            return CertificationPhase.Takeoff;

        // ── Default: sideline (cruise / en-route) ─────────────────────────
        // Sideline Lw is the middle-of-the-road value — appropriate for
        // en-route cruise where neither takeoff thrust nor approach idle applies.
        return CertificationPhase.Sideline;
    }
}


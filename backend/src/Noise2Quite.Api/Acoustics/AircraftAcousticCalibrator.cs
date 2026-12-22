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
//     The aircraft passes OVERHEAD, after thrust cutback, so the reference
//     distance is its height at that point. That height is not in the
//     certification file. We ASSUME r_to = 450 m (order of magnitude for a
//     twin-jet at maximum weight); it should be calibrated per aircraft class.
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
//     The aircraft passes OVERHEAD the microphone and the certified level is
//     set by that pass, so r_ap = 120 m, the height. The 2 000 m is the distance
//     from microphone to threshold, not from aircraft to microphone.
//
//  WHICH LEVEL APPLIES WHEN
//  ────────────────────────
//  Departure: the lateral level is the full-power level. The flyover level is
//  measured after cutback, so it only applies once thrust has been reduced.
//  Arrival: the approach level.
//  Brought back to the same distance, a 737-800 at full power is about 9 dB
//  louder than on approach.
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
//  Approach    120      52.6             +52.6
//
//  TOTAL EPNdB → Lw OFFSETS (per phase)
//  ──────────────────────────────────────
//  Lw = EPNL − 23 + (20·log10(r) + 11)
//
//  Phase       r (m)    EpndbToLw offset
//  ──────────────────────────────────────
//  Takeoff     450      −23 + 65.1 = +42.1  → rounded to +42
//  Sideline    450      −23 + 65.1 = +42.1  → rounded to +42
//  Approach    120      −23 + 52.6 = +29.6  → rounded to +30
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
    /// The reference distance is the aircraft height at that point, after cutback.
    /// 450 m is an assumption, to be calibrated per aircraft class.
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
    /// The aircraft passes overhead, so the reference distance is that height.
    /// </summary>
    public const double ApproachRef_m = 120.0;

    // ── Departure thrust profile ──────────────────────────────────────────────

    /// <summary>
    /// Height above ground (m) up to which a departure is at full power.
    /// About 1 000 ft, where noise-abatement procedures typically reduce thrust.
    /// </summary>
    public const double FullPowerMaxHeight_m = 300.0;

    /// <summary>
    /// Height above ground (m) from which the post-cutback level applies.
    /// About 3 000 ft. The level is blended in between because the actual thrust
    /// is unknown, which also avoids a step in the computed noise.
    /// </summary>
    public const double ReducedPowerMinHeight_m = 900.0;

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
    ///   Approach         (r = 120 m): 20·log10(120) + 11 ≈ 52.6 dB → +53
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
    ///   Approach : −23 + 52.6 = +29.6 dB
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
    ///       ICAO certification distance for the selected phase (450 m for a
    ///       departure, 120 m for an arrival).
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
        var departure = DepartureLevel_dB(calibrated, snapshot.Alt_m);
        var (lw, r_ref) = phase switch
        {
            FlightPhase.Departure => (departure, SidelineRef_m),
            FlightPhase.Unknown   => (EitherDepartureOrArrival_dB(calibrated, departure), SidelineRef_m),
            _                     => (calibrated.Lw_Approach_dB, ApproachRef_m),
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
    /// Departure source level at 450 m: lateral (full power) near the ground,
    /// flyover (post-cutback) higher up, linear in dB in between.
    /// </summary>
    private static double DepartureLevel_dB(AircraftAcousticParametersV2 c, double height_m)
    {
        // Same distance for both ends of the blend.
        var reduced = c.Lw_TakeOff_dB + 20.0 * Math.Log10(TakeoffRef_m / SidelineRef_m);
        var t = Math.Clamp(
            (height_m - FullPowerMaxHeight_m) / (ReducedPowerMinHeight_m - FullPowerMaxHeight_m), 0.0, 1.0);
        return c.Lw_Sideline_dB + t * (reduced - c.Lw_Sideline_dB);
    }

    /// <summary>
    /// Energy mean of departure and arrival at 450 m, for an aircraft whose vertical
    /// rate is unknown: height alone cannot tell the two apart.
    /// </summary>
    private static double EitherDepartureOrArrival_dB(AircraftAcousticParametersV2 c, double departure_dB)
    {
        var arrival_dB = c.Lw_Approach_dB + 20.0 * Math.Log10(ApproachRef_m / SidelineRef_m);
        return 10.0 * Math.Log10(
            (Math.Pow(10.0, departure_dB / 10.0) + Math.Pow(10.0, arrival_dB / 10.0)) / 2.0);
    }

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

/// <summary>What the aircraft is doing, as far as its noise source is concerned.</summary>
public enum FlightPhase
{
    /// <summary>Takeoff roll or climb: takeoff thrust, then climb thrust.</summary>
    Departure,
    /// <summary>Descending.</summary>
    Arrival,
    /// <summary>
    /// Level flight. Uses the arrival level: near an airport this is mostly an
    /// intermediate approach, and at equal distance it is close to the
    /// post-cutback level (0.3 dB apart for a 737-800).
    /// </summary>
    Level,
    /// <summary>No vertical rate available.</summary>
    Unknown,
}

/// <summary>
/// Selects the <see cref="FlightPhase"/> from the vertical rate, or the takeoff roll.
/// Height is deliberately not used: a departure and an arrival cross the same heights.
/// </summary>
public static class PhaseSelector
{
    /// <summary>Vertical rate (m/s) beyond which the aircraft is climbing or descending.</summary>
    public const double VerticalRateThreshold_mps = 0.5;

    /// <param name="snapshot">Aircraft kinematic state from ADS-B.</param>
    /// <param name="verticalRate_mps">
    ///   Vertical rate in m/s (positive = climbing). Null = use the snapshot's value.
    /// </param>
    public static FlightPhase SelectPhase(
        AircraftSnapshotState snapshot,
        double? verticalRate_mps = null)
        => snapshot.TakeoffRoll ? FlightPhase.Departure : (verticalRate_mps ?? snapshot.VerticalRate_mps) switch
        {
            null                          => FlightPhase.Unknown,
            > VerticalRateThreshold_mps   => FlightPhase.Departure,
            < -VerticalRateThreshold_mps  => FlightPhase.Arrival,
            _                             => FlightPhase.Level,
        };
}

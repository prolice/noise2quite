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
//     A 737-800 at full power comes out near 146 dB(A) here, deduced from its
//     certified level: no published measurement was found for its engines.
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
//     Empirically, EPNL ≈ LAmax + 11 to 14 dB for a flyover.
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
//  Departure: the lateral level is the full-power level. Higher up the thrust is reduced
//  to climb thrust, about 1.5 dB quieter. The flyover level is quieter still: it is measured
//  after a cutback to the lowest thrust the certification allows, which airliners do not
//  climb with. Used for the climb, it gave 5 to 7 dB less than the ANP levels.
//  Arrival and level flight: the approach level, plus what the thrust adds. Level flight
//  needs more thrust than a descent, see ThrustEstimate.
//  Brought back to the same distance, a 737-800 at full power is about 9 dB
//  louder than on approach.
//
//  TABLES OF THE DIRECTIVE
//  ───────────────────────
//  Types listed in AnpAircraft do not use any of this: their level comes from the thrust and
//  distance tables of Directive (EU) 2015/996. Neither do those that borrow the tables of a
//  similar type, such as the A320neo. The certified levels are for all the others.
//
//  EPNdB → LAmax
//  ─────────────
//  There is no exact conversion: it depends on the spectrum and on the pass. We use
//    LAmax ≈ EPNL − 12 dB
//  PNdB reads about 12 dB above dB(A) for jet noise, tones add a little, and the
//  duration correction is close to zero: its 10 s reference is about the length of a
//  pass. Published differences (MDPI Aerospace 2022, 9, 27): 12.2 dB flyover, 11.3 dB
//  lateral, 13.9 dB approach, for one simulated aircraft.
//  Checked against measured 737-800 passes, see MeasuredLevelTests. The former −23 dB
//  counted 13 dB of duration correction and gave levels about 11 dB too low.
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
//     approximation, see EPNdB → LAmax above.
//  •  Directivity is NOT captured in a single Lw value: the propagation model only
//     adds the one of the takeoff roll.
//  •  Tone corrections (ΔC) embedded in EPNdB can be +2–5 dB for some aircraft.
//     They are part of the 12 dB, without explicit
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
    /// Height above ground (m) from which a departure is at climb thrust. About 3 000 ft.
    /// The level is blended in between because the actual thrust is unknown, which also
    /// avoids a step in the computed noise.
    /// </summary>
    public const double ReducedPowerMinHeight_m = 900.0;

    /// <summary>
    /// How much quieter climb thrust is than takeoff thrust (dB). An estimate, which gives
    /// back the ANP departure levels of the 737 MAX 8 and A320 within 3 dB up to 2 300 m.
    /// </summary>
    public const double ClimbThrustReduction_dB = 1.5;

    /// <summary>
    /// Vertical rate (m/s) from which an aircraft is at departure power. About 500 ft/min.
    /// The thrust is unknown, so the level is blended between
    /// <see cref="PhaseSelector.VerticalRateThreshold_mps"/> and this rate.
    /// </summary>
    public const double FullClimbRate_mps = 2.5;

    /// <summary>0 in level flight or descent, 1 in a real climb, linear in between.</summary>
    public static double ClimbShare(double verticalRate_mps)
        => Math.Clamp((verticalRate_mps - PhaseSelector.VerticalRateThreshold_mps)
                    / (FullClimbRate_mps - PhaseSelector.VerticalRateThreshold_mps), 0.0, 1.0);

    /// <summary>
    /// Heights above ground (m) between which the climb directivity fades out: 5 000 and
    /// 10 000 ft. Its sources describe departures near airports and say nothing higher up, so
    /// the fading is an assumption.
    /// </summary>
    public const double ClimbDirectivityMaxHeight_m = 1524.0, NoClimbDirectivityHeight_m = 3048.0;

    // ── Acoustic conversion offsets ───────────────────────────────────────────

    /// <summary>
    /// EPNdB → LAmax (dB). An average, right within about 2 dB: see the notes at the top.
    /// Every level computed from it is in dB(A).
    /// </summary>
    public const double EpndbToLpPeak_Offset = -12.0;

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
    ///     Lp_peak = EPNdB_p + EpndbToLpPeak_Offset          (−12 dB)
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
    /// <param name="anp">Tables of the directive for this type, used instead of the certified levels.</param>
    /// <param name="actualMtow_tons">
    ///   Actual (or estimated) takeoff weight for this flight (tonnes).
    ///   When null, defaults to <see cref="AircraftNoiseReference.MaxMtow_Tons"/>
    ///   → MTOW scaling term = 0 dB.
    /// </param>
    public static AircraftAcousticParametersV2 FromReference(
        AircraftNoiseReference reference,
        double? actualMtow_tons  = null,
        AnpAircraft? anp         = null)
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
            MaxMtow_Tons      = reference.MaxMtow_Tons,
            ActualMtow_Tons   = actual,
            IsPropeller       = reference.IsPropeller,
            Anp               = anp,
        };
    }

    /// <summary>
    /// Selects the most appropriate <see cref="AircraftAcousticParameters"/> for a
    /// given instantaneous aircraft snapshot. The level goes from arrival to departure
    /// without a step as the aircraft starts to climb, see <see cref="ClimbShare"/>.
    ///
    /// The returned object has:
    ///   <list type="bullet">
    ///     <item><description>
    ///       <see cref="AircraftAcousticParameters.ComputationMode"/> =
    ///       <see cref="NoiseComputationMode.CalibratedEpnDbMode"/>
    ///     </description></item>
    ///     <item><description>
    ///       <see cref="AircraftAcousticParameters.ReferenceDistance_m"/> set to the
    ///       distance of the lateral certification point (450 m) for every phase.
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
        var curve = calibrated.Anp is { } anp ? DirectiveCurve(anp, snapshot, verticalRate_mps ?? snapshot.VerticalRate_mps) : null;
        // Every level is taken at the same distance, so that they can be blended.
        var departure = DepartureLevel_dB(calibrated, snapshot.Alt_m);
        var arrival   = At450m_dB(calibrated.Lw_Approach_dB, ApproachRef_m);
        // Use the explicit parameter if provided; fall back to what's in the snapshot.
        var vz = verticalRate_mps ?? snapshot.VerticalRate_mps;
        var lw = snapshot.TakeoffRoll ? departure
            : vz is { } rate
                ? Blend(NotClimbing_dB(calibrated, snapshot, rate, arrival, departure), departure, ClimbShare(rate))
                // Unknown vertical rate: height alone cannot tell the two apart, so energy mean.
                : 10.0 * Math.Log10((Math.Pow(10.0, departure / 10.0) + Math.Pow(10.0, arrival / 10.0)) / 2.0);

        var climb = ClimbShare(vz ?? 0.0);
        var roll  = snapshot.TakeoffRoll ? 1.0
            : climb * Math.Clamp(1.0 - snapshot.Alt_m / FullPowerMaxHeight_m, 0.0, 1.0);
        var low   = Math.Clamp((NoClimbDirectivityHeight_m - snapshot.Alt_m)
                             / (NoClimbDirectivityHeight_m - ClimbDirectivityMaxHeight_m), 0.0, 1.0);

        return new AircraftAcousticParameters
        {
            AircraftId          = aircraftId,
            Lw_dB               = curve?.Level_dB(SidelineRef_m) ?? lw,
            Curve               = curve,
            ComputationMode     = NoiseComputationMode.CalibratedEpnDbMode,
            ReferenceDistance_m = SidelineRef_m,
            RollDirectivity     = roll,
            ClimbDirectivity    = calibrated.IsPropeller ? 0.0 : Math.Max(0.0, climb - roll) * low,
        };
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    /// <summary>
    /// Noise by distance from the tables, at the thrust the track needs. Same steps as with the
    /// certified levels: approach, then departure as the aircraft starts to climb.
    /// </summary>
    private static NoiseCurve DirectiveCurve(AnpAircraft anp, AircraftSnapshotState s, double? verticalRate_mps)
    {
        // Typical speeds when it is unknown: 140 kt on approach, 160 kt after takeoff.
        var landing = s.GroundSpeed_mps > 0 ? s.GroundSpeed_mps : 72.0;
        var leaving = s.GroundSpeed_mps > 0 ? s.GroundSpeed_mps : 82.0;
        NoiseCurve Departure(double rate, double height)
            => anp.DepartureNoise(anp.DepartureThrust_lb(leaving, rate, height, s.Acceleration_mps2));
        NoiseCurve Approach(double rate)
            => anp.ApproachNoise(anp.ApproachThrust_lb(landing, rate, s.Alt_m));

        if (s.TakeoffRoll) return Departure(0, 0);
        if (verticalRate_mps is not { } vz)
            return NoiseCurve.Mean(Approach(-0.052 * landing), Departure(0.1 * leaving, s.Alt_m));
        return ClimbShare(vz) switch
        {
            0.0       => Approach(vz),
            1.0       => Departure(vz, s.Alt_m),
            var share => NoiseCurve.Blend(Approach(vz), Departure(vz, s.Alt_m), share),
        };
    }

    private static double Blend(double from, double to, double share) => from + share * (to - from);

    /// <summary>
    /// Level at 450 m of an aircraft that descends or flies level: the approach level, plus the
    /// gain of its estimated thrust. Never above the departure level. The thrust data are those of
    /// jets, so propeller aircraft keep the approach level; so does an unknown speed.
    /// </summary>
    private static double NotClimbing_dB(
        AircraftAcousticParametersV2 c, AircraftSnapshotState snapshot, double verticalRate_mps, double arrival, double departure)
    {
        if (c.IsPropeller || snapshot.GroundSpeed_mps <= 0) return arrival;
        var share = ThrustEstimate.Share(snapshot.GroundSpeed_mps, verticalRate_mps, snapshot.Alt_m);
        return Math.Min(arrival + ThrustEstimate.Gain_dB(share), Math.Max(arrival, departure));
    }

    /// <summary>
    /// Departure source level at 450 m: lateral (full power) near the ground, climb thrust
    /// higher up, linear in dB in between. Never below the certified flyover level.
    /// </summary>
    private static double DepartureLevel_dB(AircraftAcousticParametersV2 c, double height_m)
    {
        var reduced = Math.Max(c.Lw_Sideline_dB - ClimbThrustReduction_dB, At450m_dB(c.Lw_TakeOff_dB, TakeoffRef_m));
        var t = Math.Clamp(
            (height_m - FullPowerMaxHeight_m) / (ReducedPowerMinHeight_m - FullPowerMaxHeight_m), 0.0, 1.0);
        return c.Lw_Sideline_dB + t * (reduced - c.Lw_Sideline_dB);
    }

    /// <summary>A certified level brought from its own distance to 450 m, on a certification day.</summary>
    private static double At450m_dB(double level_dB, double distance_m)
        => level_dB - 20.0 * Math.Log10(SidelineRef_m / distance_m)
         - (AirAbsorption.Certification.Loss_dB(SidelineRef_m) - AirAbsorption.Certification.Loss_dB(distance_m));

    /// <summary>
    /// Converts an EPNdB value to the source level stored in
    /// <see cref="AircraftAcousticParametersV2"/> for use with
    /// <see cref="NoiseComputationMode.CalibratedEpnDbMode"/>.
    ///
    /// The stored value is <b>Lp at the ICAO reference microphone</b>:
    ///   Lp_ref = EPNdB + EpndbToLpPeak_Offset   (−12 dB)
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
        var lpRef = epndb + EpndbToLpPeak_Offset;   // −12 dB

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

    /// <summary>Reference MTOW from the certification database (tonnes).</summary>
    public double MaxMtow_Tons      { get; init; }

    /// <summary>
    /// Actual MTOW used for scaling (tonnes).
    /// Equals <see cref="MaxMtow_Tons"/> when no per-flight weight is available.
    /// </summary>
    public double ActualMtow_Tons   { get; init; }

    /// <inheritdoc cref="AircraftNoiseReference.IsPropeller"/>
    public bool IsPropeller         { get; init; }

    /// <summary>Tables of the directive for this type. Null: the certified levels are used.</summary>
    public AnpAircraft? Anp         { get; init; }
}

/// <summary>What the aircraft is doing, as far as its noise source is concerned.</summary>
public enum FlightPhase
{
    /// <summary>Takeoff roll or climb: takeoff thrust, then climb thrust.</summary>
    Departure,
    /// <summary>Descending.</summary>
    Arrival,
    /// <summary>
    /// Level flight: the arrival level plus what its thrust adds, usually 1 to 3 dB near an
    /// airport. See <see cref="ThrustEstimate"/>.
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

namespace Noise2Quite.Acoustics;

/// <summary>
/// Physics engine for aircraft noise propagation.
///
/// Supports two computation modes selected via <see cref="NoiseComputationMode"/>:
///
///   <b>LegacyPhpMode</b>  — faithful C# port of noise_model.php.
///     Geometric spreading: 20·log10(d) + 11  (absolute Lw, 4π spherical).
///     Source level: Lw_dB is a true sound-power level.
///
///   <b>CalibratedEpnDbMode</b>  — physics-correct EPNdB path.
///     Geometric spreading: 20·log10(d / r_ref)  (relative to ICAO cert distance).
///     Source level: Lw_dB is back-calculated Lp at the reference microphone.
///     r_ref comes from <see cref="AircraftAcousticParameters.ReferenceDistance_m"/>.
///
/// Reference coordinate system used in <see cref="ComputeVirtualNoiseSnapshot"/>:
///   Origin  = receiver position (lat/lon projected to metres via flat-earth)
///   X-axis  = East
///   Y-axis  = North
///   Z-axis  = Up, above local ground for both aircraft and receiver
/// </summary>
public static class AircraftNoiseModel
{
    /// <summary>Earth radius used for flat-earth projection (metres).</summary>
    private const double EarthRadius_m = 6_371_000.0;

    // ── Scalar acoustic functions ─────────────────────────────────────────────

    /// <summary>
    /// Directivity of a jet rolling for takeoff (dB): ECAC Doc 29, 5th ed., vol. 2, eq. 4-24a
    /// and 4-25. Loudest about 120° from the nose (+0.9 dB), much quieter straight behind
    /// (−13.5 dB), fading beyond 762 m. Zero in the front half, as in Doc 29.
    /// </summary>
    /// <param name="angleRad">Angle from the tail: 0 behind, π ahead.</param>
    public static double RollDirectivity_dB(double angleRad, double distance_m)
    {
        var rad = Math.PI - Math.Clamp(angleRad, 0.0, Math.PI);   // from the nose
        if (rad <= Math.PI / 2.0) return 0.0;
        var deg = rad * 180.0 / Math.PI;
        var ln  = Math.Log(rad);
        var gain = 2329.44 - 8.0573 * deg + 11.51 * Math.Exp(rad)
                 - 3.4601 * deg / ln - 17403338.3 * ln / (deg * deg);
        return gain * Math.Min(1.0, 762.0 / distance_m);
    }

    /// <summary>
    /// Directivity of a jet climbing after takeoff (dB): the one of the German regulation
    /// AzB 2008 (eq. 33 and 34, factors {1, −1, 1}) for the departures of every modern jet
    /// class. Loudest 106° from the nose, so once the aircraft has passed: 0 dB there,
    /// −0.9 dB abeam, −4 dB ahead, −13 dB straight behind. AzB has none for arrivals.
    ///
    /// Ahead of 53° the formula rises again. The level is held there instead: the A320
    /// departures measured for sonAIR (Zellmann, 2018, fig. 5.6) keep falling, and holding it
    /// fits the recorded 737-800 departures of Manchester better.
    /// </summary>
    /// <param name="angleRad">Angle from the tail: 0 behind, π ahead.</param>
    public static double ClimbDirectivity_dB(double angleRad)
    {
        const double quietestAhead = 52.58 * Math.PI / 180.0, loudest = 3.947;
        var rad = Math.Max(Math.PI - Math.Clamp(angleRad, 0.0, Math.PI), quietestAhead);   // from the nose
        return 3.0 * (Math.Cos(rad) - Math.Cos(2.0 * rad) + Math.Cos(3.0 * rad)) - loudest;
    }

    /// <summary>Speed of sound (m/s) at about 15 °C. It changes by 2 % for 10 °C.</summary>
    public const double SpeedOfSound_mps = 340.0;

    /// <summary>
    /// How long ago (s) the aircraft emitted the sound now heard, flying straight at a constant
    /// speed until then: |receiver − aircraft + velocity·t| = c·t. At 600 m overhead this is
    /// 1.8 s, or 150 m of flight: an aircraft is always heard behind where it is seen.
    /// Zero at speeds no airliner has: the position is then suspect too.
    /// </summary>
    public static double SoundDelay_s(Vec3 toReceiver, Vec3 velocity)
    {
        var v2 = Vec3.Dot(velocity, velocity);
        if (v2 >= 0.95 * 0.95 * SpeedOfSound_mps * SpeedOfSound_mps) return 0.0;
        var rate  = SpeedOfSound_mps * SpeedOfSound_mps - v2;
        var along = Vec3.Dot(toReceiver, velocity);
        return (along + Math.Sqrt(along * along + rate * Vec3.Dot(toReceiver, toReceiver))) / rate;
    }

    /// <summary>Geometric (spherical) spreading attenuation (dB).</summary>
    public static double GeometricSpreading_dB(
        double distance_m,
        NoiseComputationMode mode               = NoiseComputationMode.LegacyPhpMode,
        double               referenceDistance_m = 1.0)
    {
        distance_m = Math.Max(distance_m, 1.0);
        if (mode == NoiseComputationMode.CalibratedEpnDbMode)
            return 20.0 * Math.Log10(distance_m / Math.Max(referenceDistance_m, 1.0));
        return 20.0 * Math.Log10(distance_m) + 11.0;
    }

    /// <summary>
    /// Lateral attenuation over soft ground (dB): ECAC Doc 29, 4th ed., vol. 2, eq. 4-18 and 4-19.
    /// Zero for an aircraft overhead, because the certified levels are measured near the
    /// ground, up to 10.9 dB for one far away on the horizon.
    /// Doc 29 defines it to the side of the track, for the loudest moment of a pass. This model
    /// works instant by instant, so the same curve is applied in every direction with the
    /// horizontal distance to the aircraft: sound also grazes the ground ahead and behind, and
    /// leaving it out there would make the level jump by 10 dB when the aircraft lifts off.
    /// </summary>
    public static double LateralAttenuation_dB(double horizontal_m, double height_m)
    {
        var elevation = Math.Max(0.0, Math.Atan2(height_m, horizontal_m) * 180.0 / Math.PI);
        if (elevation > 50.0) return 0.0;
        var longRange = 1.137 - 0.0229 * elevation + 9.72 * Math.Exp(-0.142 * elevation);
        var distance  = horizontal_m > 914.0 ? 1.0 : 1.089 * (1.0 - Math.Exp(-0.00274 * horizontal_m));
        return distance * Math.Max(0.0, longRange);
    }

    // ── Core propagation model (single authoritative routine) ────────────────

    /// <summary>
    /// All intermediate propagation terms produced by one noise computation.
    /// Used by debug path so it gets IDENTICAL values to the production path.
    /// </summary>
    public sealed record PropagationDetail(
        double Distance_m,
        double SoundDelay_s,
        /// <summary>Angle above the horizon the sound arrives from.</summary>
        double Elevation_deg,
        double DirectivityAngle_deg,
        double Directivity_dB,
        double GeometricSpreading_dB,
        double AtmosphericAbsorption_dB,
        double GroundEffect_dB,
        double TotalAttenuation_dB,
        double Lp_dB
    );

    /// <summary>
    /// Single authoritative propagation routine.
    /// Returns all intermediate terms AND the final Lp.
    ///
    /// The wind is left out, as in ECAC Doc 29: its effect on propagation has no agreed formula.
    ///
    /// Formula: Lp = Lw_dB + D(ψ) − (Adiv + Aatm + Aground), in dB(A): the instantaneous level,
    /// whose highest value over a pass is the LAmax.
    ///
    /// The aircraft is given where it is now. The distance and the angles are those of where it
    /// was when it emitted the sound heard now, see <see cref="SoundDelay_s"/>.
    ///
    /// Used for the stations, the footprint and the debug trace, so they always agree.
    /// </summary>
    public static PropagationDetail ComputeAircraftNoiseWithDetail(
        Vec3   aircraftPos,
        Vec3   aircraftVel,
        Vec3   receiverPos,
        AircraftAcousticParameters source,
        AirAbsorption air,
        double softGround = 1.0)
    {
        var delay   = SoundDelay_s(Vec3.Sub(receiverPos, aircraftPos), aircraftVel);
        var emitted = Vec3.Sub(aircraftPos, Vec3.Scale(aircraftVel, delay));
        // An aircraft that has just lifted off was on the runway, not below it.
        emitted = new Vec3(emitted.X, emitted.Y, Math.Max(emitted.Z, Math.Min(aircraftPos.Z, AircraftHeight.Min_m)));

        var propagation = Vec3.Sub(receiverPos, emitted);
        var distance    = Math.Max(Vec3.Norm(propagation), 1.0);
        var propDir     = Vec3.Normalize(propagation);

        double d_dB   = 0.0;
        double psiDeg = 0.0;
        var    speed  = Vec3.Norm(aircraftVel);
        if (speed > 0.1)
        {
            var backAxis = Vec3.Scale(Vec3.Normalize(aircraftVel), -1.0);
            var cosPsi   = Math.Clamp(Vec3.Dot(backAxis, propDir), -1.0, 1.0);
            var psi      = Math.Acos(cosPsi);
            psiDeg       = psi * 180.0 / Math.PI;
            d_dB         = source.RollDirectivity  * RollDirectivity_dB(psi, distance)
                         + source.ClimbDirectivity * ClimbDirectivity_dB(psi);
        }

        var aDiv    = GeometricSpreading_dB(distance, source.ComputationMode, source.ReferenceDistance_m ?? 1.0);
        // The certified levels already include the absorption up to their reference distance.
        var aAtm    = air.Loss_dB(distance) - (source.ComputationMode == NoiseComputationMode.CalibratedEpnDbMode
            ? AirAbsorption.Certification.Loss_dB(source.ReferenceDistance_m ?? 1.0) : 0.0);
        // The tables hold spreading and absorption together, for the average atmosphere: what they
        // lose beyond the spreading is absorption, then corrected for the weather of the day.
        if (source.Curve is { } curve)
            aAtm = source.Lw_dB - curve.Level_dB(distance) - aDiv + air.Loss_dB(distance) - AirAbsorption.Standard.Loss_dB(distance);
        var horizontal = Math.Sqrt(propagation.X * propagation.X + propagation.Y * propagation.Y);
        var aGround = softGround * LateralAttenuation_dB(horizontal, -propagation.Z);
        var att     = aDiv + aAtm + aGround;

        return new PropagationDetail(
            Distance_m:               distance,
            SoundDelay_s:             delay,
            Elevation_deg:            Math.Atan2(-propagation.Z, horizontal) * 180.0 / Math.PI,
            DirectivityAngle_deg:     psiDeg,
            Directivity_dB:           d_dB,
            GeometricSpreading_dB:    aDiv,
            AtmosphericAbsorption_dB: aAtm,
            GroundEffect_dB:          aGround,
            TotalAttenuation_dB:      att,
            Lp_dB:                    source.Lw_dB + d_dB - att
        );
    }

    // ── High-level snapshot helpers ───────────────────────────────────────────

    /// <summary>
    /// Computes the noise snapshot at one receiver from one aircraft.
    /// Returns a <see cref="NoiseAtReceiverResult"/> that carries the final Lp and distance.
    /// </summary>
    public static NoiseAtReceiverResult ComputeVirtualNoiseSnapshot(
        AircraftAcousticParameters aircraft,
        AircraftSnapshotState      snapshot,
        Receiver                   receiver,
        Meteo?                     meteo = null)
    {
        var latR_rad = DegToRad(receiver.LatDeg);
        var latA_rad = DegToRad(snapshot.LatDeg);
        var lonA_rad = DegToRad(snapshot.LonDeg);
        var lonR_rad = DegToRad(receiver.LonDeg);

        var dxA = (lonA_rad - lonR_rad) * Math.Cos(latR_rad) * EarthRadius_m;
        var dyA = (latA_rad - latR_rad) * EarthRadius_m;
        var dzA = snapshot.Alt_m;

        var aircraftPos = new Vec3(dxA, dyA, dzA);
        var receiverPos = new Vec3(0.0, 0.0, receiver.Height_m);

        var trackRad = DegToRad(snapshot.Track_deg);
        var vx       = snapshot.GroundSpeed_mps * Math.Sin(trackRad);
        var vy       = snapshot.GroundSpeed_mps * Math.Cos(trackRad);
        var vz       = snapshot.VerticalRate_mps ?? 0.0;
        var aircraftVel = new Vec3(vx, vy, vz);

        var detail = ComputeAircraftNoiseWithDetail(
            aircraftPos, aircraftVel, receiverPos, aircraft, meteo?.Air ?? AirAbsorption.Standard, receiver.SoftGround);

        return new NoiseAtReceiverResult
        {
            ReceiverId      = receiver.Id,
            AircraftId      = aircraft.AircraftId,
            Lp_dB          = detail.Lp_dB,
            Distance_m     = Vec3.Norm(Vec3.Sub(receiverPos, aircraftPos)),   // to where it is shown
            EmissionDistance_m = detail.Distance_m,
            Elevation_deg  = detail.Elevation_deg,
            ReceiverLatDeg = receiver.LatDeg,
            ReceiverLonDeg = receiver.LonDeg,
            SnapshotLatDeg = snapshot.LatDeg,
            SnapshotLonDeg = snapshot.LonDeg,
        };
    }

    /// <summary>Computes noise at many receivers from one aircraft.</summary>
    public static IReadOnlyList<NoiseAtReceiverResult> ComputeNoiseForAircraftAtReceivers(
        AircraftAcousticParameters    aircraft,
        AircraftSnapshotState         snapshot,
        IReadOnlyCollection<Receiver> receivers,
        Meteo?                        meteo = null)
    {
        var results = new List<NoiseAtReceiverResult>(receivers.Count);
        foreach (var r in receivers)
            results.Add(ComputeVirtualNoiseSnapshot(aircraft, snapshot, r, meteo));
        return results;
    }

    /// <summary>
    /// Computes aggregated noise at many receivers from many aircraft.
    /// Lp_total = 10·log₁₀(Σ 10^(Lp_i/10))
    /// </summary>
    public static IReadOnlyList<ReceiverNoiseAggregate> ComputeNoiseForTrafficSnapshot(
        IReadOnlyCollection<TrafficEntry>  traffic,
        IReadOnlyCollection<Receiver>      receivers,
        Meteo?                             meteo = null)
    {
        var aggregates = new List<ReceiverNoiseAggregate>(receivers.Count);
        foreach (var receiver in receivers)
        {
            var details   = new List<NoiseAtReceiverResult>(traffic.Count);
            var linearSum = 0.0;
            foreach (var entry in traffic)
            {
                var result = ComputeVirtualNoiseSnapshot(entry.Aircraft, entry.Snapshot, receiver, meteo);
                details.Add(result);
                if (result.Lp_dB >= AircraftAcousticParameters.MinContributionLp_dB)
                    linearSum += Math.Pow(10.0, result.Lp_dB / 10.0);
            }
            aggregates.Add(new ReceiverNoiseAggregate
            {
                Receiver   = receiver,
                Details    = details,
                LpTotal_dB = linearSum > 0.0 ? 10.0 * Math.Log10(linearSum) : 0.0,
            });
        }
        return aggregates;
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    private static double DegToRad(double deg) => deg * Math.PI / 180.0;
}


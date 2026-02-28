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
///   Z-axis  = Up (MSL for aircraft; AGL for receiver)
/// </summary>
public static class AircraftNoiseModel
{
    /// <summary>Earth radius used for flat-earth projection (metres).</summary>
    private const double EarthRadius_m = 6_371_000.0;

    /// <summary>
    /// Maximum absolute value of the meteorological effect (dB).
    /// Clamps the meteo term to [−MaxMeteo_dB, +MaxMeteo_dB].
    /// </summary>
    private const double MaxMeteo_dB = 5.0;

    // ── Scalar acoustic functions ─────────────────────────────────────────────

    /// <summary>Aircraft directivity pattern (dB). Peak at rear arc (ψ = π).</summary>
    public static double AircraftDirectivity_dB(double angleRad, double dmax_dB = 6.0)
    {
        angleRad = Math.Clamp(angleRad, 0.0, Math.PI);
        const double Afront = 20.0;
        const double N_back = 4.0;
        var cosHalf = Math.Max(0.0, Math.Cos(0.5 * angleRad));
        var shape   = Math.Pow(cosHalf, N_back);
        return shape * dmax_dB - (1.0 - shape) * Afront;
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

    /// <summary>Atmospheric absorption attenuation (dB). Returns max(0, α·d).</summary>
    public static double AtmosphericAbsorption_dB(double distance_m, double alpha_dB_per_m)
        => Math.Max(0.0, alpha_dB_per_m * distance_m);

    /// <summary>Ground effect attenuation (dB). Exponential saturation model.</summary>
    public static double GroundEffect_dB(double distance_m, double groundAbsCoeff)
    {
        groundAbsCoeff = Math.Clamp(groundAbsCoeff, 0.0, 1.0);
        const double R0 = 200.0;
        var amax   = 3.0 * groundAbsCoeff;
        var factor = 1.0 - Math.Exp(-distance_m / R0);
        return Math.Max(0.0, amax * factor);
    }

    /// <summary>
    /// Meteorological (wind) effect on sound propagation (dB).
    /// Clamped to [−MaxMeteo_dB, +MaxMeteo_dB].
    /// </summary>
    public static double MeteoEffect_dB(Vec3 windVector, Vec3 propagationDir, double distance_m)
    {
        var u = Vec3.Norm(windVector);
        if (u <= 0.1) return 0.0;
        const double Uref = 10.0;
        const double Cmet = 1.0;
        var windDir = Vec3.Normalize(windVector);
        var propDir = Vec3.Normalize(propagationDir);
        var cosPhi  = Math.Clamp(Vec3.Dot(windDir, propDir), -1.0, 1.0);
        var dist_km = distance_m / 1000.0;
        var raw     = -Cmet * cosPhi * (u / Uref) * dist_km;
        return Math.Clamp(raw, -MaxMeteo_dB, MaxMeteo_dB);
    }

    // ── Core propagation model (single authoritative routine) ────────────────

    /// <summary>
    /// All intermediate propagation terms produced by one noise computation.
    /// Used by debug path so it gets IDENTICAL values to the production path.
    /// </summary>
    public sealed record PropagationDetail(
        double Distance_m,
        double DirectivityAngle_deg,
        double Directivity_dB,
        double GeometricSpreading_dB,
        double AtmosphericAbsorption_dB,
        double GroundEffect_dB,
        double MeteoEffect_dB,
        double TotalAttenuation_dB,
        double Lp_dB
    );

    /// <summary>
    /// Single authoritative propagation routine.
    /// Returns all intermediate terms AND the final Lp.
    ///
    /// Formula: Lp = Lw_dB + D(ψ) − (Adiv + Aatm + Aground + Ameteo)
    ///
    /// Used by <see cref="ComputeAircraftNoiseAtReceiver"/> (production) and
    /// <see cref="VirtualNoiseComputerService.ComputeDebugAsync"/> (debug) so both
    /// paths are guaranteed to produce identical intermediate values.
    /// </summary>
    public static PropagationDetail ComputeAircraftNoiseWithDetail(
        Vec3   aircraftPos,
        Vec3   aircraftVel,
        Vec3   receiverPos,
        double lw_dB,
        double alpha_dB_per_m,
        double groundAbsCoeff,
        Vec3   windVector,
        double directivityMax_dB,
        NoiseComputationMode mode                = NoiseComputationMode.LegacyPhpMode,
        double               referenceDistance_m = 1.0)
    {
        var propagation = Vec3.Sub(receiverPos, aircraftPos);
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
            d_dB         = AircraftDirectivity_dB(psi, directivityMax_dB);
        }

        var aDiv    = GeometricSpreading_dB(distance, mode, referenceDistance_m);
        var aAtm    = AtmosphericAbsorption_dB(distance, alpha_dB_per_m);
        var aGround = GroundEffect_dB(distance, groundAbsCoeff);
        var aMeteo  = MeteoEffect_dB(windVector, propDir, distance);
        var att     = aDiv + aAtm + aGround + aMeteo;

        return new PropagationDetail(
            Distance_m:               distance,
            DirectivityAngle_deg:     psiDeg,
            Directivity_dB:           d_dB,
            GeometricSpreading_dB:    aDiv,
            AtmosphericAbsorption_dB: aAtm,
            GroundEffect_dB:          aGround,
            MeteoEffect_dB:           aMeteo,
            TotalAttenuation_dB:      att,
            Lp_dB:                    lw_dB + d_dB - att
        );
    }

    /// <summary>
    /// Computes Lp at a receiver from one aircraft.
    /// Thin wrapper around <see cref="ComputeAircraftNoiseWithDetail"/> for callers
    /// that only need the final scalar.
    /// </summary>
    public static double ComputeAircraftNoiseAtReceiver(
        Vec3   aircraftPos,
        Vec3   aircraftVel,
        Vec3   receiverPos,
        double lw_dB,
        double alpha_dB_per_m,
        double groundAbsCoeff,
        Vec3   windVector,
        double directivityMax_dB,
        NoiseComputationMode mode                = NoiseComputationMode.LegacyPhpMode,
        double               referenceDistance_m = 1.0)
        => ComputeAircraftNoiseWithDetail(
               aircraftPos, aircraftVel, receiverPos,
               lw_dB, alpha_dB_per_m, groundAbsCoeff,
               windVector, directivityMax_dB, mode, referenceDistance_m).Lp_dB;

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

        var windSpeed = meteo?.WindSpeed_mps ?? 0.0;
        var windDir   = meteo?.WindDir_deg   ?? 0.0;
        var windToRad = DegToRad((windDir + 180.0) % 360.0);
        var windVec   = new Vec3(
            windSpeed * Math.Sin(windToRad),
            windSpeed * Math.Cos(windToRad),
            0.0);

        var mode  = aircraft.ComputationMode;
        var r_ref = aircraft.ReferenceDistance_m ?? 1.0;

        var detail = ComputeAircraftNoiseWithDetail(
            aircraftPos, aircraftVel, receiverPos,
            aircraft.Lw_dB, aircraft.Alpha_dB_per_m, aircraft.GroundAbsCoeff,
            windVec, aircraft.DirectivityMax_dB, mode, r_ref);

        return new NoiseAtReceiverResult
        {
            ReceiverId      = receiver.Id,
            AircraftId      = aircraft.AircraftId,
            Lp_dB          = detail.Lp_dB,
            Distance_m     = detail.Distance_m,
            ReceiverLatDeg = receiver.LatDeg,
            ReceiverLonDeg = receiver.LonDeg,
            SnapshotLatDeg = snapshot.LatDeg,
            SnapshotLonDeg = snapshot.LonDeg,
            WindSpeed_mps  = windSpeed,
            WindDir_deg    = windDir,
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


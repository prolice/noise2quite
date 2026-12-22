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

    /// <summary>
    /// Maximum absolute value of the meteorological effect (dB).
    /// Clamps the meteo term to [−MaxMeteo_dB, +MaxMeteo_dB].
    /// </summary>
    private const double MaxMeteo_dB = 5.0;

    // ── Scalar acoustic functions ─────────────────────────────────────────────

    /// <summary>
    /// Aircraft directivity (dB): +dmax behind (ψ = 0), 0 abeam and overhead (ψ = 90°),
    /// −dmax ahead (ψ = 180°). Zero at 90° because the certified source levels already
    /// describe the overhead or lateral pass.
    /// </summary>
    public static double AircraftDirectivity_dB(double angleRad, double dmax_dB = 6.0)
        => dmax_dB * Math.Cos(Math.Clamp(angleRad, 0.0, Math.PI));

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

    /// <summary>
    /// Lateral attenuation over soft ground (dB): ECAC Doc 29, 4th ed., vol. 2, eq. 4-18 and 4-19.
    /// Zero for an aircraft overhead, because the certified levels are measured near the
    /// ground, up to 10.9 dB for one far away on the horizon.
    /// Doc 29 defines it to the side of the track; this model works instant by instant, so the
    /// same curve is applied in every direction with the horizontal distance to the aircraft.
    /// </summary>
    public static double LateralAttenuation_dB(double horizontal_m, double height_m)
    {
        var elevation = Math.Max(0.0, Math.Atan2(height_m, horizontal_m) * 180.0 / Math.PI);
        if (elevation > 50.0) return 0.0;
        var longRange = 1.137 - 0.0229 * elevation + 9.72 * Math.Exp(-0.142 * elevation);
        var distance  = horizontal_m > 914.0 ? 1.0 : 1.089 * (1.0 - Math.Exp(-0.00274 * horizontal_m));
        return distance * Math.Max(0.0, longRange);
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
    /// Used for the stations, the footprint and the debug trace, so they always agree.
    /// </summary>
    public static PropagationDetail ComputeAircraftNoiseWithDetail(
        Vec3   aircraftPos,
        Vec3   aircraftVel,
        Vec3   receiverPos,
        AircraftAcousticParameters source,
        Vec3   windVector)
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
            d_dB         = AircraftDirectivity_dB(psi, source.DirectivityMax_dB);
        }

        var aDiv    = GeometricSpreading_dB(distance, source.ComputationMode, source.ReferenceDistance_m ?? 1.0);
        var aAtm    = AtmosphericAbsorption_dB(distance, source.Alpha_dB_per_m);
        var aGround = LateralAttenuation_dB(
            Math.Sqrt(propagation.X * propagation.X + propagation.Y * propagation.Y), -propagation.Z);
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

        var windSpeed = meteo?.WindSpeed_mps ?? 0.0;
        var windDir   = meteo?.WindDir_deg   ?? 0.0;
        var windToRad = DegToRad((windDir + 180.0) % 360.0);
        var windVec   = new Vec3(
            windSpeed * Math.Sin(windToRad),
            windSpeed * Math.Cos(windToRad),
            0.0);

        var detail = ComputeAircraftNoiseWithDetail(
            aircraftPos, aircraftVel, receiverPos, aircraft, windVec);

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


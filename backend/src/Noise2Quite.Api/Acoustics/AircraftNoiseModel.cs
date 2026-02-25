namespace Noise2Quite.Acoustics;

/// <summary>
/// Physics engine for aircraft noise propagation.
///
/// Faithful C# port of the PHP noise_model.php functions.
/// All formulas and clamping behaviour are preserved exactly.
///
/// Reference coordinate system used in <see cref="ComputeVirtualNoiseSnapshot"/>:
///   Origin  = receiver position (lat/lon projected to metres via flat-earth)
///   X-axis  = East
///   Y-axis  = North
///   Z-axis  = Up
/// </summary>
public static class AircraftNoiseModel
{
    /// <summary>Earth radius used for flat-earth projection (metres).</summary>
    private const double EarthRadius_m = 6_371_000.0;

    // ── Scalar acoustic functions ─────────────────────────────────────────────

    /// <summary>
    /// Aircraft directivity pattern (dB).
    ///
    /// The pattern peaks at the rear arc (ψ = π) and attenuates towards the front.
    /// Uses a cosine-half-power shaping function with a front-arc penalty.
    ///
    /// Formula (PHP faithfully ported):
    ///   shape   = max(0, cos(ψ/2))^n_back
    ///   D(ψ)    = shape × Dmax − (1 − shape) × Afront
    ///
    /// Parameters hard-coded to match PHP model:
    ///   Afront = 20 dB, n_back = 4.
    /// </summary>
    /// <param name="angleRad">Angle between aircraft velocity vector (reversed) and
    ///   the receiver direction (radians). Clamped to [0, π].</param>
    /// <param name="dmax_dB">Maximum rear-arc directivity gain (dB). Default 6 dB.</param>
    public static double AircraftDirectivity_dB(double angleRad, double dmax_dB = 6.0)
    {
        // Clamp angle to [0, π]
        angleRad = Math.Clamp(angleRad, 0.0, Math.PI);

        const double Afront = 20.0;
        const double N_back = 4.0;

        var cosHalf = Math.Max(0.0, Math.Cos(0.5 * angleRad));
        var shape   = Math.Pow(cosHalf, N_back);

        return shape * dmax_dB - (1.0 - shape) * Afront;
    }

    /// <summary>
    /// Geometric (spherical) spreading attenuation (dB).
    ///
    /// Formula: 20·log₁₀(d) + 11
    ///   (equivalent to 4π spherical spreading with 1 m reference distance)
    ///
    /// Minimum distance clamped to 1 m to avoid log(0).
    /// </summary>
    /// <param name="distance_m">Slant distance from source to receiver (metres).</param>
    public static double GeometricSpreading_dB(double distance_m)
    {
        distance_m = Math.Max(distance_m, 1.0);
        return 20.0 * Math.Log10(distance_m) + 11.0;
    }

    /// <summary>
    /// Atmospheric absorption attenuation (dB).
    /// Returns max(0, α · d).
    /// </summary>
    /// <param name="distance_m">Propagation distance (metres).</param>
    /// <param name="alpha_dB_per_m">Absorption coefficient (dB/m).
    ///   PHP default: 0.5 dB/km = 0.0005 dB/m.</param>
    public static double AtmosphericAbsorption_dB(double distance_m, double alpha_dB_per_m)
        => Math.Max(0.0, alpha_dB_per_m * distance_m);

    /// <summary>
    /// Ground effect attenuation (dB).
    ///
    /// Exponential saturation model:
    ///   Aground = max(0, Amax · (1 − exp(−d / r₀)))
    ///   Amax    = 3 · groundAbsCoeff
    ///   r₀      = 200 m
    /// </summary>
    /// <param name="distance_m">Propagation distance (metres).</param>
    /// <param name="groundAbsCoeff">Absorption coefficient [0, 1].
    ///   0 = rigid ground (maximum reflection), 1 = fully absorbing.</param>
    public static double GroundEffect_dB(double distance_m, double groundAbsCoeff)
    {
        groundAbsCoeff = Math.Clamp(groundAbsCoeff, 0.0, 1.0);
        const double R0   = 200.0;
        var          amax = 3.0 * groundAbsCoeff;
        var          factor = 1.0 - Math.Exp(-distance_m / R0);
        return Math.Max(0.0, amax * factor);
    }

    /// <summary>
    /// Meteorological (wind) effect on sound propagation (dB).
    ///
    /// Downwind propagation reduces attenuation; upwind increases it.
    ///
    /// Formula:
    ///   Amet = −Cmet · cos(φ) · (U / Uref) · d_km
    ///   Cmet = 1 dB/km at Uref = 10 m/s
    ///   φ    = angle between wind direction and propagation direction
    ///
    /// Returns 0 when wind speed ≤ 0.1 m/s.
    /// </summary>
    /// <param name="windVector">Wind velocity vector (m/s, pointing TO direction).</param>
    /// <param name="propagationDir">Unit vector from source to receiver.</param>
    /// <param name="distance_m">Propagation distance (metres).</param>
    public static double MeteoEffect_dB(Vec3 windVector, Vec3 propagationDir, double distance_m)
    {
        var u = Vec3.Norm(windVector);
        if (u <= 0.1) return 0.0;

        const double Uref = 10.0;
        const double Cmet = 1.0; // dB/km at Uref

        var windDir  = Vec3.Normalize(windVector);
        var propDir  = Vec3.Normalize(propagationDir);
        var cosPhi   = Math.Clamp(Vec3.Dot(windDir, propDir), -1.0, 1.0);

        var dist_km  = distance_m / 1000.0;
        return -Cmet * cosPhi * (u / Uref) * dist_km;
    }

    // ── Core propagation model ────────────────────────────────────────────────

    /// <summary>
    /// Computes the sound-pressure level (dB re 20 µPa) at a receiver due to one aircraft.
    ///
    /// Total attenuation = geometric spreading + atmospheric absorption
    ///                   + ground effect + meteorological effect.
    /// Lp = Lw + D(ψ) − totalAttenuation.
    /// </summary>
    /// <param name="aircraftPos">Aircraft position in local Cartesian frame (m).</param>
    /// <param name="aircraftVel">Aircraft velocity vector (m/s).</param>
    /// <param name="receiverPos">Receiver position in local Cartesian frame (m).</param>
    /// <param name="lw_dB">Sound-power level at source (dB).</param>
    /// <param name="alpha_dB_per_m">Atmospheric absorption coefficient (dB/m).</param>
    /// <param name="groundAbsCoeff">Ground absorption coefficient [0, 1].</param>
    /// <param name="windVector">Wind velocity vector (m/s).</param>
    /// <param name="directivityMax_dB">Maximum rear-arc directivity (dB).</param>
    public static double ComputeAircraftNoiseAtReceiver(
        Vec3   aircraftPos,
        Vec3   aircraftVel,
        Vec3   receiverPos,
        double lw_dB,
        double alpha_dB_per_m,
        double groundAbsCoeff,
        Vec3   windVector,
        double directivityMax_dB)
    {
        // Propagation vector: from aircraft to receiver
        var propagation = Vec3.Sub(receiverPos, aircraftPos);
        var distance    = Vec3.Norm(propagation);
        if (distance <= 0.1) distance = 0.1;
        var propDir = Vec3.Normalize(propagation);

        // Directivity: angle between reversed velocity and receiver direction
        double d_dB;
        var speed = Vec3.Norm(aircraftVel);
        if (speed <= 0.1)
        {
            d_dB = 0.0;
        }
        else
        {
            var velDir   = Vec3.Normalize(aircraftVel);
            var backAxis = Vec3.Scale(velDir, -1.0);
            var cosPsi   = Math.Clamp(Vec3.Dot(backAxis, propDir), -1.0, 1.0);
            var psi      = Math.Acos(cosPsi);
            d_dB         = AircraftDirectivity_dB(psi, directivityMax_dB);
        }

        var aDiv    = GeometricSpreading_dB(distance);
        var aAtm    = AtmosphericAbsorption_dB(distance, alpha_dB_per_m);
        var aGround = GroundEffect_dB(distance, groundAbsCoeff);
        var aMeteo  = MeteoEffect_dB(windVector, propDir, distance);

        var totalAtt = aDiv + aAtm + aGround + aMeteo;
        return lw_dB + d_dB - totalAtt;
    }

    // ── High-level snapshot helpers ───────────────────────────────────────────

    /// <summary>
    /// Computes the noise snapshot at one receiver from one aircraft.
    ///
    /// Coordinate convention:
    ///   The receiver is placed at the local origin (0, 0, height_m).
    ///   The aircraft position is projected to local East/North/Up coordinates
    ///   using a flat-earth approximation centred on the receiver.
    ///
    /// Wind direction convention (matching PHP model):
    ///   meteo.WindDir_deg is the direction FROM which the wind blows (met convention).
    ///   Internally converted to the direction TO which the wind travels (+180°).
    /// </summary>
    public static NoiseAtReceiverResult ComputeVirtualNoiseSnapshot(
        AircraftAcousticParameters aircraft,
        AircraftSnapshotState      snapshot,
        Receiver                   receiver,
        Meteo?                     meteo = null)
    {
        // ── Coordinate projection (flat-earth, receiver as origin) ────────────
        var latR_rad = DegToRad(receiver.LatDeg);
        var lonR_rad = DegToRad(receiver.LonDeg);
        var latA_rad = DegToRad(snapshot.LatDeg);
        var lonA_rad = DegToRad(snapshot.LonDeg);

        var dxA = (lonA_rad - lonR_rad) * Math.Cos(latR_rad) * EarthRadius_m; // East
        var dyA = (latA_rad - latR_rad) * EarthRadius_m;                        // North
        var dzA = snapshot.Alt_m;                                               // Up

        var aircraftPos = new Vec3(dxA, dyA, dzA);
        var receiverPos = new Vec3(0.0, 0.0, receiver.Height_m);

        // ── Velocity vector from track + ground speed ─────────────────────────
        var trackRad    = DegToRad(snapshot.Track_deg);
        var aircraftVel = new Vec3(
            snapshot.GroundSpeed_mps * Math.Sin(trackRad),  // East component
            snapshot.GroundSpeed_mps * Math.Cos(trackRad),  // North component
            0.0);

        // ── Wind vector (met convention → "to" direction) ─────────────────────
        var windSpeed  = meteo?.WindSpeed_mps ?? 0.0;
        var windDir    = meteo?.WindDir_deg   ?? 0.0;
        var windToRad  = DegToRad((windDir + 180.0) % 360.0);
        var windVec    = new Vec3(
            windSpeed * Math.Sin(windToRad),
            windSpeed * Math.Cos(windToRad),
            0.0);

        // ── Propagation model ─────────────────────────────────────────────────
        var lp = ComputeAircraftNoiseAtReceiver(
            aircraftPos,
            aircraftVel,
            receiverPos,
            aircraft.Lw_dB,
            aircraft.Alpha_dB_per_m,
            aircraft.GroundAbsCoeff,
            windVec,
            aircraft.DirectivityMax_dB);

        var distance = Vec3.Norm(Vec3.Sub(receiverPos, aircraftPos));

        return new NoiseAtReceiverResult
        {
            ReceiverId      = receiver.Id,
            AircraftId      = aircraft.AircraftId,
            Lp_dB          = lp,
            Distance_m     = distance,
            ReceiverLatDeg = receiver.LatDeg,
            ReceiverLonDeg = receiver.LonDeg,
            SnapshotLatDeg = snapshot.LatDeg,
            SnapshotLonDeg = snapshot.LonDeg,
            WindSpeed_mps  = windSpeed,
            WindDir_deg    = windDir,
        };
    }

    /// <summary>
    /// Computes the noise at many receivers from one aircraft.
    /// </summary>
    public static IReadOnlyList<NoiseAtReceiverResult> ComputeNoiseForAircraftAtReceivers(
        AircraftAcousticParameters         aircraft,
        AircraftSnapshotState              snapshot,
        IReadOnlyCollection<Receiver>      receivers,
        Meteo?                             meteo = null)
    {
        var results = new List<NoiseAtReceiverResult>(receivers.Count);
        foreach (var r in receivers)
            results.Add(ComputeVirtualNoiseSnapshot(aircraft, snapshot, r, meteo));
        return results;
    }

    /// <summary>
    /// Computes aggregated noise at many receivers from many aircraft.
    ///
    /// For each receiver the per-aircraft levels are summed energetically:
    ///   Lp_total = 10 · log₁₀( Σ 10^(Lp_i / 10) )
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
                var result = ComputeVirtualNoiseSnapshot(
                    entry.Aircraft, entry.Snapshot, receiver, meteo);
                details.Add(result);
                // Energetic summation: convert dB → linear power, accumulate
                linearSum += Math.Pow(10.0, result.Lp_dB / 10.0);
            }

            // Convert linear sum back to dB (guard against log(0))
            var lpTotal = linearSum > 0.0
                ? 10.0 * Math.Log10(linearSum)
                : 0.0;   // no aircraft contributed → silent

            aggregates.Add(new ReceiverNoiseAggregate
            {
                Receiver   = receiver,
                Details    = details,
                LpTotal_dB = lpTotal,
            });
        }

        return aggregates;
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    private static double DegToRad(double deg) => deg * Math.PI / 180.0;
}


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
    /// Clamps the meteo term to [−MaxMeteo_dB, +MaxMeteo_dB] to prevent
    /// runaway corrections at long distances or high wind speeds.
    /// Physical basis: ISO 9613-2 meteo corrections rarely exceed ±5 dB
    /// for propagation distances relevant to this model (≤ 10 km).
    /// </summary>
    private const double MaxMeteo_dB = 5.0;

    // ── Scalar acoustic functions ─────────────────────────────────────────────

    /// <summary>
    /// Aircraft directivity pattern (dB).
    ///
    /// The pattern peaks at the rear arc (ψ = π) and attenuates towards the front.
    /// Uses a cosine-half-power shaping function with a front-arc penalty.
    ///
    /// Formula (PHP faithfully ported):
    ///   shape   = max(0, cos(ψ/2))^N_back
    ///   D(ψ)    = shape × dmax − (1 − shape) × Afront
    ///
    /// Parameters:
    ///   Afront = 20 dB (front-arc attenuation penalty)
    ///   N_back = 4     (rear-arc shaping exponent)
    ///
    /// ψ definition: angle between the <em>reversed</em> velocity vector
    ///   (pointing tail-to-nose) and the direction from aircraft to receiver.
    ///   ψ = 0  → receiver is directly behind the aircraft  (rear arc, max noise)
    ///   ψ = π  → receiver is directly in front             (front arc, min noise)
    ///
    /// Note: the velocity vector fed in should be the full 3-D vector so that
    /// overhead passes (where the receiver is nearly below the aircraft) are
    /// handled correctly.
    /// </summary>
    /// <param name="angleRad">
    ///   Angle ψ between reversed-velocity and receiver direction (radians).
    ///   Clamped to [0, π].
    /// </param>
    /// <param name="dmax_dB">Maximum rear-arc directivity gain (dB). Default 6 dB.</param>
    public static double AircraftDirectivity_dB(double angleRad, double dmax_dB = 6.0)
    {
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
    /// Two formulas depending on <paramref name="mode"/>:
    ///
    /// <b>LegacyPhpMode</b> (default):
    ///   <c>20·log10(d) + 11</c>
    ///   Equivalent to 4π spherical spreading with a 1 m reference distance.
    ///   Correct when <c>Lw_dB</c> is a true sound-power level.
    ///
    /// <b>CalibratedEpnDbMode</b>:
    ///   <c>20·log10(d / r_ref)</c>
    ///   Relative spreading from the ICAO certification reference distance.
    ///   At <c>d = r_ref</c> the spreading term is 0 dB (Lp = source level).
    ///   At <c>d = 2·r_ref</c> the spreading term is −6 dB (standard inverse square).
    ///   Correct when <c>Lw_dB</c> is actually <c>Lp</c> at <c>r_ref</c>.
    ///
    /// Minimum distance clamped to 1 m to avoid log(0).
    /// </summary>
    /// <param name="distance_m">Slant distance from source to receiver (metres).</param>
    /// <param name="mode">Computation mode (default <see cref="NoiseComputationMode.LegacyPhpMode"/>).</param>
    /// <param name="referenceDistance_m">
    ///   ICAO certification distance (metres).  Required and must be &gt; 0 when
    ///   <paramref name="mode"/> is <see cref="NoiseComputationMode.CalibratedEpnDbMode"/>.
    ///   Ignored in <see cref="NoiseComputationMode.LegacyPhpMode"/>.
    /// </param>
    public static double GeometricSpreading_dB(
        double distance_m,
        NoiseComputationMode mode             = NoiseComputationMode.LegacyPhpMode,
        double               referenceDistance_m = 1.0)
    {
        distance_m = Math.Max(distance_m, 1.0);

        if (mode == NoiseComputationMode.CalibratedEpnDbMode)
        {
            var rRef = Math.Max(referenceDistance_m, 1.0);
            return 20.0 * Math.Log10(distance_m / rRef);
        }

        // LegacyPhpMode: absolute formula
        return 20.0 * Math.Log10(distance_m) + 11.0;
    }

    /// <summary>
    /// Atmospheric absorption attenuation (dB).
    /// Returns <c>max(0, α · d)</c>.
    /// </summary>
    /// <param name="distance_m">Propagation distance (metres).</param>
    /// <param name="alpha_dB_per_m">
    ///   Absorption coefficient (dB/m).  PHP default: 0.5 dB/km = 0.0005 dB/m.
    /// </param>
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
    /// <param name="groundAbsCoeff">
    ///   Ground absorption coefficient [0, 1].
    ///   0 = rigid ground (maximum reflection), 1 = fully absorbing.
    /// </param>
    public static double GroundEffect_dB(double distance_m, double groundAbsCoeff)
    {
        groundAbsCoeff = Math.Clamp(groundAbsCoeff, 0.0, 1.0);
        const double R0 = 200.0;
        var amax        = 3.0 * groundAbsCoeff;
        var factor      = 1.0 - Math.Exp(-distance_m / R0);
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
    /// Result is clamped to [−<see cref="MaxMeteo_dB"/>, +<see cref="MaxMeteo_dB"/>]
    /// (default ±5 dB) to prevent physically unreasonable corrections at long
    /// distances or high wind speeds.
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

        var windDir = Vec3.Normalize(windVector);
        var propDir = Vec3.Normalize(propagationDir);
        var cosPhi  = Math.Clamp(Vec3.Dot(windDir, propDir), -1.0, 1.0);

        var dist_km = distance_m / 1000.0;
        var raw     = -Cmet * cosPhi * (u / Uref) * dist_km;

        return Math.Clamp(raw, -MaxMeteo_dB, MaxMeteo_dB);
    }

    // ── Core propagation model ────────────────────────────────────────────────

    /// <summary>
    /// Computes the sound-pressure level (dB re 20 µPa) at a receiver due to one aircraft.
    ///
    /// Formula:
    ///   Lp = Lw_dB + D(ψ) − (Adiv + Aatm + Aground + Ameteo)
    ///
    /// where:
    ///   Adiv    = geometric spreading (formula depends on <see cref="NoiseComputationMode"/>)
    ///   Aatm    = atmospheric absorption (α · d)
    ///   Aground = ground effect (exponential saturation)
    ///   Ameteo  = meteorological effect (wind, clamped to ±5 dB)
    ///   D(ψ)    = directivity in the direction of the receiver
    ///
    /// The directivity angle ψ is computed from the <b>full 3-D velocity vector</b>
    /// (including vertical rate when available) so that overhead passes are handled
    /// correctly.  When <paramref name="aircraftVel"/>.Z ≠ 0 the vertical component
    /// is included in the back-axis computation.
    /// </summary>
    /// <param name="aircraftPos">Aircraft position in local Cartesian frame (m).</param>
    /// <param name="aircraftVel">
    ///   Aircraft velocity vector (m/s).  Set Z ≠ 0 (vertical rate) for correct
    ///   directivity during climbs, descents, and overhead passes.
    /// </param>
    /// <param name="receiverPos">Receiver position in local Cartesian frame (m).</param>
    /// <param name="lw_dB">
    ///   Source level (dB).  Interpretation depends on <paramref name="mode"/>:
    ///   true Lw in <see cref="NoiseComputationMode.LegacyPhpMode"/>;
    ///   Lp at reference distance in <see cref="NoiseComputationMode.CalibratedEpnDbMode"/>.
    /// </param>
    /// <param name="alpha_dB_per_m">Atmospheric absorption coefficient (dB/m).</param>
    /// <param name="groundAbsCoeff">Ground absorption coefficient [0, 1].</param>
    /// <param name="windVector">Wind velocity vector (m/s).</param>
    /// <param name="directivityMax_dB">Maximum rear-arc directivity (dB).</param>
    /// <param name="mode">Computation mode controlling the spreading formula.</param>
    /// <param name="referenceDistance_m">
    ///   ICAO reference distance (m) for <see cref="NoiseComputationMode.CalibratedEpnDbMode"/>.
    ///   Ignored in <see cref="NoiseComputationMode.LegacyPhpMode"/>.
    /// </param>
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
    {
        // ── Propagation geometry ─────────────────────────────────────────────
        var propagation = Vec3.Sub(receiverPos, aircraftPos);
        var distance    = Vec3.Norm(propagation);
        if (distance < 1.0) distance = 1.0;   // hard floor: 1 m
        var propDir = Vec3.Normalize(propagation);

        // ── Directivity (full 3-D velocity) ──────────────────────────────────
        // Use the complete 3-D velocity vector so that the directivity angle ψ
        // is correct for climbing, descending, and overhead passes.
        // When the velocity is purely horizontal (Z = 0) this degenerates to the
        // same result as the legacy 2-D computation.
        double d_dB;
        var    speed = Vec3.Norm(aircraftVel);
        if (speed <= 0.1)
        {
            d_dB = 0.0;
        }
        else
        {
            var velDir   = Vec3.Normalize(aircraftVel);       // unit velocity (3-D)
            var backAxis = Vec3.Scale(velDir, -1.0);          // tail-to-nose reversed
            var cosPsi   = Math.Clamp(Vec3.Dot(backAxis, propDir), -1.0, 1.0);
            var psi      = Math.Acos(cosPsi);
            d_dB         = AircraftDirectivity_dB(psi, directivityMax_dB);
        }

        // ── Attenuation terms ─────────────────────────────────────────────────
        var aDiv    = GeometricSpreading_dB(distance, mode, referenceDistance_m);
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
    ///   The receiver is placed at the local origin (0, 0, receiver.Height_m).
    ///   The aircraft position is projected to local East/North/Up coordinates
    ///   using a flat-earth approximation centred on the receiver.
    ///   Aircraft Z = snapshot.Alt_m (barometric MSL).
    ///   Receiver Z = receiver.Height_m (AGL ≈ MSL for flat terrain near airport).
    ///
    /// Velocity convention:
    ///   Horizontal components derived from track + ground speed.
    ///   Vertical component = snapshot.VerticalRate_mps (0 when not available).
    ///   Including the vertical rate gives a correct 3-D directivity angle,
    ///   especially for steep climbs / descents and overhead passes.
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
        // ── Flat-earth projection (receiver as origin) ────────────────────────
        var latR_rad = DegToRad(receiver.LatDeg);
        var lonR_rad = DegToRad(receiver.LonDeg);
        var latA_rad = DegToRad(snapshot.LatDeg);
        var lonA_rad = DegToRad(snapshot.LonDeg);

        var dxA = (lonA_rad - lonR_rad) * Math.Cos(latR_rad) * EarthRadius_m;  // East  (m)
        var dyA = (latA_rad - latR_rad) * EarthRadius_m;                         // North (m)
        var dzA = snapshot.Alt_m;                                                // Up, MSL (m)

        var aircraftPos = new Vec3(dxA, dyA, dzA);
        var receiverPos = new Vec3(0.0, 0.0, receiver.Height_m);  // AGL ≈ MSL near airport

        // ── Full 3-D velocity vector ──────────────────────────────────────────
        // Horizontal: from ground track + ground speed.
        // Vertical:   from ADS-B vertical rate (null → 0).
        var trackRad = DegToRad(snapshot.Track_deg);
        var vx       = snapshot.GroundSpeed_mps * Math.Sin(trackRad);  // East
        var vy       = snapshot.GroundSpeed_mps * Math.Cos(trackRad);  // North
        var vz       = snapshot.VerticalRate_mps ?? 0.0;               // Up
        var aircraftVel = new Vec3(vx, vy, vz);

        // ── Wind vector (met FROM-direction → TO-direction) ───────────────────
        var windSpeed = meteo?.WindSpeed_mps ?? 0.0;
        var windDir   = meteo?.WindDir_deg   ?? 0.0;
        var windToRad = DegToRad((windDir + 180.0) % 360.0);
        var windVec   = new Vec3(
            windSpeed * Math.Sin(windToRad),
            windSpeed * Math.Cos(windToRad),
            0.0);

        // ── Propagation ───────────────────────────────────────────────────────
        var mode  = aircraft.ComputationMode;
        var r_ref = aircraft.ReferenceDistance_m ?? 1.0;

        var lp = ComputeAircraftNoiseAtReceiver(
            aircraftPos,
            aircraftVel,
            receiverPos,
            aircraft.Lw_dB,
            aircraft.Alpha_dB_per_m,
            aircraft.GroundAbsCoeff,
            windVec,
            aircraft.DirectivityMax_dB,
            mode,
            r_ref);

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
    ///
    /// Aircraft with Lp below <see cref="AircraftAcousticParameters.MinContributionLp_dB"/>
    /// are excluded from the sum to avoid sub-audible contributions inflating the total.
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

                // Guard: skip sub-threshold contributions
                if (result.Lp_dB >= AircraftAcousticParameters.MinContributionLp_dB)
                    linearSum += Math.Pow(10.0, result.Lp_dB / 10.0);
            }

            var lpTotal = linearSum > 0.0
                ? 10.0 * Math.Log10(linearSum)
                : 0.0;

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


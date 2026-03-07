using Noise2Quite.Acoustics;
using System.Collections.Concurrent;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;

namespace Noise2Quite.Api.Services;

// ─── DTO ──────────────────────────────────────────────────────────────────────

/// <summary>
/// Precomputed polar noise footprint profile for one aircraft at one altitude bucket.
///
/// The profile describes, for each azimuth angle (0..360°), the ground distance at
/// which the SPL crosses each threshold.  This is the "heavy" part of the footprint
/// computation and is cached by <see cref="FootprintProfileService"/>.
///
/// <b>Coordinate frame (BODY FRAME — rear-biased):</b>
/// Azimuth 0° = aircraft nose (forward); 180° = aircraft tail (rear).
/// The frontend must rotate the polygon by the aircraft heading so that the
/// rear lobe (strongest) appears behind the direction of travel.
/// </summary>
/// <param name="AzimuthStepDeg">Angular resolution (e.g. 2°).</param>
/// <param name="ThresholdsDb">Threshold levels in ascending order, e.g. [40,50,60,70].</param>
/// <param name="RadiiMetersByThresh">
///   Outer array indexed same as <see cref="ThresholdsDb"/>.
///   Inner array is <c>count = 360 / AzimuthStepDeg</c> radii (metres).
///   <c>radiiMetersByThresh[0]</c> = r40 array (largest radii).
///   <c>radiiMetersByThresh[3]</c> = r70 array (smallest radii).
/// </param>
/// <param name="ProfileAltitudeFt">Altitude at compute time (rounded to nearest 1000 ft bucket).</param>
/// <param name="ComputedAtUtc">UTC timestamp of the computation.</param>
/// <param name="CacheKey">Opaque key that uniquely identifies this profile configuration.</param>
/// <param name="OrientationMode">
///   Debug: describes how azimuths are expressed.  Value: "body-frame rear-biased".
///   Azimuth 0° = nose, 180° = tail.  Frontend must rotate by heading.
/// </param>
/// <param name="GroundAbsorptionModelName">Debug: name of ground-absorption model in use.</param>
/// <param name="GroundAbsorptionD0_m">Debug: ramp distance d0 (metres).</param>
/// <param name="GroundAbsorptionAmax0_dB">Debug: maximum ground attenuation at sea level (dB).</param>
/// <param name="GroundAbsorptionP">Debug: altitude exponent p.</param>
/// <param name="GroundAbsorptionSamples">Debug: attenuation samples at reference distances.</param>
public sealed record FootprintProfileDto(
    double     AzimuthStepDeg,
    int[]      ThresholdsDb,
    double[][] RadiiMetersByThresh,
    int        ProfileAltitudeFt,
    DateTime   ComputedAtUtc,
    string     CacheKey,
    // ── Debug / orientation info ──────────────────────────────────────────────
    string                   OrientationMode              = "body-frame rear-biased",
    string                   GroundAbsorptionModelName    = "ramped",
    double                   GroundAbsorptionD0_m         = GroundAbsorptionModel.Default_D0_m,
    double                   GroundAbsorptionAmax0_dB     = GroundAbsorptionModel.Default_Amax0_dB,
    double                   GroundAbsorptionP            = GroundAbsorptionModel.Default_P,
    GroundAbsorptionSamples? GroundAbsorptionSamples      = null
);

// ─── Service ──────────────────────────────────────────────────────────────────

/// <summary>
/// Computes and caches polar noise footprint profiles for aircraft.
///
/// A footprint profile describes, in all azimuth directions, the ground distance
/// at which the SPL crosses each threshold (40 / 50 / 60 / 70 dB).
///
/// Computation is performed once per (aircraft-params × altitude-bucket × weather-key)
/// and reused until the aircraft's altitude changes by ≥ 1000 ft from the reference.
///
/// Thread-safe: the cache is a <see cref="ConcurrentDictionary{TKey,TValue}"/>.
/// </summary>
public sealed class FootprintProfileService
{
    // ── Computation constants ──────────────────────────────────────────────────

    private const double StandardPressureHpa = 1013.25;
    private const double FeetPerHpa = 27.0;
    /// <summary>Angular step (degrees). 2° → 180 samples per threshold.</summary>
    private const double AzimuthStepDeg = 2.0;

    /// <summary>SPL thresholds computed per azimuth.</summary>
    private static readonly int[] ThresholdsDb = [40, 50, 60, 70];

    /// <summary>Minimum search distance for binary search (metres).</summary>
    private const double RMin_m = 10.0;

    /// <summary>
    /// Base maximum search distance for binary search (metres) at low altitude.
    /// Scaled up dynamically for high-altitude cases — see <see cref="ComputeRMax"/>.
    /// </summary>
    private const double RMaxBase_m = 80_000.0;

    /// <summary>
    /// Scale factor applied to altitude (metres) to expand the binary-search
    /// window at high altitudes: RMax = max(RMaxBase, alt_m × RMaxAltFactor).
    /// Value of 20 means at 3 048 m (10 000 ft) max radius = ~61 km, still
    /// comfortably below the base 80 km.  Ensures no clamp for any valid altitude.
    /// </summary>
    private const double RMaxAltFactor = 25.0;

    /// <summary>Binary search convergence tolerance (metres).</summary>
    private const double BinarySearchTol_m = 5.0;

    /// <summary>
    /// Maximum binary search iterations (bounded for performance).
    /// 15 iterations give ±(RMax / 2^15) ≈ ±2.4 m resolution at 80 km range.
    /// </summary>
    private const int MaxBinarySearchIter = 15;

    /// <summary>
    /// Maximum footprint altitude (feet).  Computation is stable up to and
    /// including this value.  Clients supplying values above this are clamped.
    /// </summary>
    public const int MaxProfileAltitudeFt = 10_000;

    /// <summary>
    /// Altitude bucket size (feet). Profiles are re-computed when |alt - profileAlt| ≥ this.
    /// </summary>
    public const int AltitudeBucketFt = 300;

    /// <summary>
    /// Maximum number of entries retained in the LRU cache.
    /// Each entry is approximately 180 × 4 × 8 bytes ≈ 5.8 KB → 500 entries ≈ 2.9 MB.
    /// </summary>
    private const int MaxCacheEntries = 500;

    // ── Receiver height for footprint computation (ground level) ──────────────
    /// <summary>Receiver height (metres) for footprint: standard 1.5 m microphone.</summary>
    private const double ReceiverHeight_m = 1.5;

    // ── Ground absorption configuration ───────────────────────────────────────
    /// <summary>
    /// Ground absorption model configuration (defaults applied; can be injected/overridden).
    /// </summary>
    private static readonly GroundAbsorptionConfig DefaultGroundAbsCfg = new();

    // ── Dependencies ──────────────────────────────────────────────────────────

    private readonly ILogger<FootprintProfileService> _log;

    // ── Cache ──────────────────────────────────────────────────────────────────

    /// <summary>
    /// Thread-safe profile cache.
    /// Key = cache key string (encodes aircraft params + alt bucket + weather hash).
    /// Value = computed FootprintProfileDto.
    /// </summary>
    private readonly ConcurrentDictionary<string, FootprintProfileDto> _cache = new();

    /// <summary>LRU eviction list (insertion order, oldest first).</summary>
    private readonly LinkedList<string> _lruOrder = new();
    private readonly object             _lruLock  = new();

    public FootprintProfileService(ILogger<FootprintProfileService> log)
    {
        _log = log;
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Returns (or computes and caches) the polar footprint profile for the given
    /// aircraft acoustic parameters and altitude.
    ///
    /// Thread-safe and deterministic for the same input.
    /// </summary>
    /// <param name="acParams">Resolved acoustic parameters for the aircraft.</param>
    /// <param name="altitudeFt">Current aircraft altitude in feet (barometric, corrected).</param>
    /// <param name="meteo">Current METAR weather snapshot (null = calm).</param>
    /// <param name="trackDeg">Aircraft true track (used for directivity in the profile).</param>
    /// <param name="groundSpeedMps">Aircraft ground speed (m/s, used for directivity).</param>
    /// <returns>Cached or freshly-computed <see cref="FootprintProfileDto"/>.</returns>


    public FootprintProfileDto GetOrCompute(
        AircraftAcousticParameters acParams,
        double                     altitudeFt,
        Meteo?                     meteo,
        double                     trackDeg       = 0.0,
        double                     groundSpeedMps = 200.0)
    {
        // Clamp raw altitude to supported maximum (10 000 ft)
        altitudeFt = Math.Clamp(altitudeFt, 0.0, MaxProfileAltitudeFt);

        // Apply QNH correction if available
        var correctedAltitudeFt = ApplyQnhCorrection(altitudeFt, meteo);

        // Clamp corrected altitude as well
        correctedAltitudeFt = Math.Clamp(correctedAltitudeFt, 0.0, MaxProfileAltitudeFt);

        // Bucket: round to nearest AltitudeBucketFt using AwayFromZero to avoid
        // .NET default banker's rounding surprises at exact midpoints.
        // Also clamp the bucket itself so it never exceeds MaxProfileAltitudeFt
        // (e.g. 10 000 ft is not divisible by 300; the highest valid bucket is 9 900 ft).
        var rawBucketFt = (int)Math.Round(
            correctedAltitudeFt / AltitudeBucketFt,
            MidpointRounding.AwayFromZero) * AltitudeBucketFt;
        var altBucketFt = Math.Min(rawBucketFt, MaxProfileAltitudeFt);
        var weatherKey  = BuildWeatherKey(meteo);
        var cacheKey    = BuildCacheKey(acParams, altBucketFt, weatherKey);

        if (_cache.TryGetValue(cacheKey, out var cached))
        {
            TouchLru(cacheKey);
            return cached;
        }

        var profile = Compute(acParams, altBucketFt, meteo, trackDeg, groundSpeedMps, cacheKey);
        AddToCache(cacheKey, profile);

        _log.LogInformation(
            "[Footprint] Computed profile rawAlt={RawAltFt} ft correctedAlt={CorrectedAltFt} ft altBucket={AltFt} ft qnh={QnhHpa} hPa key={Key}",
            altitudeFt,
            correctedAltitudeFt,
            altBucketFt,
            meteo?.Qnh_hPa,
            cacheKey);

        return profile;
    }

    private static double ApplyQnhCorrection(double altitudeFt, Meteo? meteo)
    {
        var qnhHpa = meteo?.Qnh_hPa;

        if (qnhHpa is null || qnhHpa <= 0)
        {
            return altitudeFt;
        }

        // Pressure altitude approximation:
        // +27 ft per hPa below standard pressure, -27 ft per hPa above
        var pressureDeltaFt = (StandardPressureHpa - qnhHpa.Value) * FeetPerHpa;

        return altitudeFt + pressureDeltaFt;
    }

    /// <summary>
    /// Checks whether the cached profile is still valid for the given altitude.
    /// Returns false when |currentAltFt − profileAltFt| ≥ 1000 ft.
    /// </summary>
    public static bool IsProfileStillValid(FootprintProfileDto profile, double currentAltFt)
        => Math.Abs(currentAltFt - profile.ProfileAltitudeFt) < AltitudeBucketFt;

    /// <summary>
    /// Clears all cached profiles.  Called on airport switch or when weather changes
    /// significantly.
    /// </summary>
    public void ClearCache() { _cache.Clear(); lock (_lruLock) { _lruOrder.Clear(); } }

    // ─── Computation ──────────────────────────────────────────────────────────

    /// <summary>
    /// Heavy computation: for each azimuth 0..360° and each threshold, find the
    /// ground distance r at which SPL equals the threshold using binary search.
    ///
    /// Coordinate system (BODY FRAME — rear-biased):
    ///   • Azimuth 0°   = aircraft nose (forward axis, +Y).
    ///   • Azimuth 180° = aircraft tail (rear axis, −Y) — strongest noise lobe.
    ///   • Aircraft is at (0, 0, alt_m) in a flat-earth local frame.
    ///   • Receiver is placed at ground level at body-frame coordinates
    ///     (r·sin(azBody), r·cos(azBody), ReceiverHeight_m) where X=right, Y=forward.
    ///   • Aircraft velocity always points along +Y (forward) in body frame.
    ///   • Wind from METAR is rotated into body frame.
    ///   • The frontend rotates the profile polygon by the aircraft heading so the
    ///     rear lobe appears behind the direction of travel.
    /// </summary>
    private static FootprintProfileDto Compute(
        AircraftAcousticParameters acParams,
        int                        altBucketFt,
        Meteo?                     meteo,
        double                     trackDeg,
        double                     groundSpeedMps,
        string                     cacheKey)
    {
        var altM    = altBucketFt * 0.3048;
        var aziStep = AzimuthStepDeg;
        var count   = (int)Math.Round(360.0 / aziStep);

        // Aircraft position in body-frame flat-earth local frame
        var aircraftPos = new Vec3(0.0, 0.0, altM);

        // ── Body-frame aircraft velocity ──────────────────────────────────────
        // In body frame: forward = +Y, right = +X, up = +Z.
        // The aircraft always flies along +Y at the given speed.
        var aircraftVelBodyFrame = new Vec3(0.0, groundSpeedMps, 0.0);

        // ── Wind: rotate world wind into body frame ───────────────────────────
        // World wind vector (East = +X, North = +Y).
        // Body forward axis in world = (sin(track), cos(track)).
        // To convert (wx, wy) to body (x_b = rightward, y_b = forward):
        //   y_b (fwd)   = wx * sin(track) + wy * cos(track)
        //   x_b (right) = wx * cos(track) - wy * sin(track)
        var trackRad    = trackDeg * Math.PI / 180.0;
        var cosTr       = Math.Cos(trackRad);
        var sinTr       = Math.Sin(trackRad);
        var windVecWorld = BuildWindVec(meteo);
        var windBodyY   = windVecWorld.X * sinTr + windVecWorld.Y * cosTr;
        var windBodyX   = windVecWorld.X * cosTr - windVecWorld.Y * sinTr;
        var windVecBody = new Vec3(windBodyX, windBodyY, 0.0);

        // ── Dynamic RMax based on altitude ────────────────────────────────────
        var rMax = ComputeRMax(altM);

        // ── Radii computation ─────────────────────────────────────────────────
        var radii = new double[ThresholdsDb.Length][];
        for (var t = 0; t < ThresholdsDb.Length; t++)
            radii[t] = new double[count];

        for (var azIdx = 0; azIdx < count; azIdx++)
        {
            // azBodyDeg in body frame: 0 = nose (+Y), 90 = right (+X), 180 = tail (−Y)
            var azBodyDeg = azIdx * aziStep;
            var azBodyRad = azBodyDeg * Math.PI / 180.0;

            // Unit direction in body frame (X = right, Y = forward)
            var dx = Math.Sin(azBodyRad);   // rightward component
            var dy = Math.Cos(azBodyRad);   // forward component

            // For each threshold (outermost first = lowest dB = largest radius)
            double prevMaxR = rMax;
            for (var tIdx = 0; tIdx < ThresholdsDb.Length; tIdx++)
            {
                var targetDb = (double)ThresholdsDb[tIdx];

                var r = BinarySearchRadius(
                    aircraftPos, aircraftVelBodyFrame, dx, dy,
                    acParams, windVecBody, targetDb,
                    RMin_m, prevMaxR, altM);

                // Monotonicity repair: r_70 ≤ r_60 ≤ r_50 ≤ r_40
                r = Math.Min(r, prevMaxR);
                prevMaxR = r;

                radii[tIdx][azIdx] = r;
            }
        }

        // ── Ground absorption debug samples ───────────────────────────────────
        var gaSamples = GroundAbsorptionModel.SampleAtDistances(altM, DefaultGroundAbsCfg);

        return new FootprintProfileDto(
            AzimuthStepDeg:            aziStep,
            ThresholdsDb:              ThresholdsDb,
            RadiiMetersByThresh:       radii,
            ProfileAltitudeFt:         altBucketFt,
            ComputedAtUtc:             DateTime.UtcNow,
            CacheKey:                  cacheKey,
            OrientationMode:           "body-frame rear-biased",
            GroundAbsorptionModelName: "ramped",
            GroundAbsorptionD0_m:      DefaultGroundAbsCfg.D0_m,
            GroundAbsorptionAmax0_dB:  DefaultGroundAbsCfg.Amax0_dB,
            GroundAbsorptionP:         DefaultGroundAbsCfg.P,
            GroundAbsorptionSamples:   gaSamples
        );
    }

    /// <summary>
    /// Computes the dynamic binary-search upper bound (RMax) for a given altitude.
    /// At low altitude returns the base 80 km; at high altitude scales proportionally
    /// to ensure the footprint boundary can be found for aircraft up to 10 000 ft.
    /// </summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static double ComputeRMax(double altM)
        => Math.Max(RMaxBase_m, altM * RMaxAltFactor);

    /// <summary>
    /// Binary search: finds the ground distance r such that
    /// SPL(aircraft at (0,0,alt), receiver at (r·dx, r·dy, ReceiverHeight_m)) ≈ targetDb.
    ///
    /// SPL decreases with distance, so we search for the crossing point.
    ///
    /// Early-out:
    ///   • If SPL at rMax ≥ targetDb → footprint wider than search range → return rMax.
    ///   • If SPL at rMin ≤ targetDb → aircraft too quiet → return rMin (radius 0-equivalent).
    ///
    /// Performance: bounded at <see cref="MaxBinarySearchIter"/> iterations.
    /// </summary>
    private static double BinarySearchRadius(
        Vec3                       aircraftPos,
        Vec3                       aircraftVel,
        double                     dx,
        double                     dy,
        AircraftAcousticParameters acParams,
        Vec3                       windVec,
        double                     targetDb,
        double                     rMin,
        double                     rMax,
        double                     altM)
    {
        var splAtMin = EvalSpl(aircraftPos, aircraftVel, dx, dy, rMin, acParams, windVec, altM);
        var splAtMax = EvalSpl(aircraftPos, aircraftVel, dx, dy, rMax, acParams, windVec, altM);

        // Early-out: footprint wider than search range
        if (splAtMax >= targetDb) return rMax;
        // Early-out: aircraft too quiet in this direction (no footprint zone)
        if (splAtMin <= targetDb) return rMin;

        var lo = rMin;
        var hi = rMax;

        for (var iter = 0; iter < MaxBinarySearchIter; iter++)
        {
            if (hi - lo < BinarySearchTol_m) break;

            var mid    = 0.5 * (lo + hi);
            var splMid = EvalSpl(aircraftPos, aircraftVel, dx, dy, mid, acParams, windVec, altM);

            if (splMid >= targetDb)
                lo = mid;   // too close — SPL still above threshold
            else
                hi = mid;   // too far — SPL already below threshold
        }

        return 0.5 * (lo + hi);
    }

    /// <summary>
    /// Evaluates SPL at a receiver placed at ground distance r in direction (dx, dy).
    /// Uses the new ramped <see cref="GroundAbsorptionModel"/> instead of the legacy
    /// <see cref="AircraftNoiseModel.GroundEffect_dB"/>.
    /// </summary>
    private static double EvalSpl(
        Vec3                       aircraftPos,
        Vec3                       aircraftVel,
        double                     dx,
        double                     dy,
        double                     r,
        AircraftAcousticParameters acParams,
        Vec3                       windVec,
        double                     altM)
    {
        var receiverPos = new Vec3(r * dx, r * dy, ReceiverHeight_m);

        // ── Propagation detail (without ground absorption — computed separately) ──
        var propagation = Vec3.Sub(receiverPos, aircraftPos);
        var distance    = Math.Max(Vec3.Norm(propagation), 1.0);
        var propDir     = Vec3.Normalize(propagation);

        // Directivity (rear-biased: backAxis = −vel direction)
        double d_dB  = 0.0;
        var speed = Vec3.Norm(aircraftVel);
        if (speed > 0.1)
        {
            var backAxis = Vec3.Scale(Vec3.Normalize(aircraftVel), -1.0);
            var cosPsi   = Math.Clamp(Vec3.Dot(backAxis, propDir), -1.0, 1.0);
            var psi      = Math.Acos(cosPsi);
            d_dB         = AircraftNoiseModel.AircraftDirectivity_dB(psi, acParams.DirectivityMax_dB);
        }

        var aDiv   = AircraftNoiseModel.GeometricSpreading_dB(distance, acParams.ComputationMode,
                         acParams.ReferenceDistance_m ?? 1.0);
        var aAtm   = AircraftNoiseModel.AtmosphericAbsorption_dB(distance, acParams.Alpha_dB_per_m);

        // ── New ramped ground absorption ──────────────────────────────────────
        // Horizontal ground distance from aircraft nadir to receiver
        var dHoriz    = Math.Sqrt(r * r);   // r already is horizontal range
        var aGround   = GroundAbsorptionModel.ComputeAttenuationDb(dHoriz, altM, DefaultGroundAbsCfg);

        var aMeteo = AircraftNoiseModel.MeteoEffect_dB(windVec, propDir, distance);
        var att    = aDiv + aAtm + aGround + aMeteo;

        return acParams.Lw_dB + d_dB - att;
    }

    // ─── Cache helpers ────────────────────────────────────────────────────────

    private void AddToCache(string key, FootprintProfileDto profile)
    {
        _cache[key] = profile;
        lock (_lruLock)
        {
            _lruOrder.AddLast(key);
            while (_lruOrder.Count > MaxCacheEntries && _lruOrder.First is { } oldest)
            {
                _cache.TryRemove(oldest.Value, out _);
                _lruOrder.RemoveFirst();
            }
        }
    }

    private void TouchLru(string key)
    {
        lock (_lruLock)
        {
            var node = _lruOrder.Find(key);
            if (node is not null)
            {
                _lruOrder.Remove(node);
                _lruOrder.AddLast(key);
            }
        }
    }

    // ─── Key builders ─────────────────────────────────────────────────────────

    private static string BuildCacheKey(
        AircraftAcousticParameters acParams,
        int                        altBucketFt,
        string                     weatherKey)
    {
        // Encode acoustic params as a stable string
        var acKey = FormattableString.Invariant(
            $"lw{acParams.Lw_dB:F1}_mode{(int)acParams.ComputationMode}_ref{acParams.ReferenceDistance_m?.ToString("F0") ?? "x"}_dmax{acParams.DirectivityMax_dB:F1}_a{acParams.Alpha_dB_per_m:F5}_gr{acParams.GroundAbsCoeff:F2}");

        var raw = $"{acKey}|alt{altBucketFt}|w{weatherKey}";

        // Produce a short hash so the key stays URL-safe
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(raw));
        return Convert.ToHexString(bytes)[..16].ToLowerInvariant();
    }

    private static string BuildWeatherKey(Meteo? meteo)
    {
        if (meteo is null) return "calm";
        // Quantize wind to reduce spurious cache misses (1 m/s, 5°)
        var spd    = (int)Math.Round(meteo.WindSpeed_mps);
        var dirBin = (int)Math.Round(meteo.WindDir_deg / 5.0) * 5;
        return $"s{spd}d{dirBin}";
    }

    private static Vec3 BuildWindVec(Meteo? meteo)
    {
        if (meteo is null) return new Vec3(0.0, 0.0, 0.0);
        var windSpeed   = meteo.WindSpeed_mps;
        var windToRad   = ((meteo.WindDir_deg + 180.0) % 360.0) * Math.PI / 180.0;
        return new Vec3(
            windSpeed * Math.Sin(windToRad),
            windSpeed * Math.Cos(windToRad),
            0.0);
    }
}








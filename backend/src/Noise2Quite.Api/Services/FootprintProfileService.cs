using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;
using System.Collections.Concurrent;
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
/// On each animation tick the frontend translates + rotates the polar profile to match
/// the current aircraft position + heading.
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
public sealed record FootprintProfileDto(
    double     AzimuthStepDeg,
    int[]      ThresholdsDb,
    double[][] RadiiMetersByThresh,
    int        ProfileAltitudeFt,
    DateTime   ComputedAtUtc,
    string     CacheKey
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

    /// <summary>Angular step (degrees). 2° → 180 samples per threshold.</summary>
    private const double AzimuthStepDeg = 2.0;

    /// <summary>SPL thresholds computed per azimuth.</summary>
    private static readonly int[] ThresholdsDb = [40, 50, 60, 70];

    /// <summary>Minimum search distance for binary search (metres).</summary>
    private const double RMin_m = 10.0;

    /// <summary>Maximum search distance for binary search (metres).</summary>
    private const double RMax_m = 80_000.0;

    /// <summary>Binary search convergence tolerance (metres).</summary>
    private const double BinarySearchTol_m = 5.0;

    /// <summary>Maximum binary search iterations.</summary>
    private const int MaxBinarySearchIter = 30;

    /// <summary>
    /// Altitude bucket size (feet). Profiles are re-computed when |alt - profileAlt| ≥ this.
    /// </summary>
    public const int AltitudeBucketFt = 1000;

    /// <summary>
    /// Maximum number of entries retained in the LRU cache.
    /// Each entry is approximately 180 × 4 × 8 bytes ≈ 5.8 KB → 500 entries ≈ 2.9 MB.
    /// </summary>
    private const int MaxCacheEntries = 500;

    // ── Receiver height for footprint computation (ground level) ──────────────
    /// <summary>Receiver height (metres) for footprint: standard 1.5 m microphone.</summary>
    private const double ReceiverHeight_m = 1.5;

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
        double                     trackDeg         = 0.0,
        double                     groundSpeedMps   = 200.0)
    {
        var altBucketFt = (int)Math.Round(altitudeFt / AltitudeBucketFt) * AltitudeBucketFt;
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
            "[Footprint] Computed profile altBucket={AltFt} ft key={Key}",
            altBucketFt, cacheKey);

        return profile;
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
    /// Coordinate system:
    ///   • Aircraft is at (0, 0, alt_m) in a flat-earth local frame.
    ///   • Receiver is placed at ground level (r·cos(az), r·sin(az), ReceiverHeight_m).
    ///   • Aircraft velocity vector points along track (North=0, East=90).
    ///   • Meteo wind from current METAR snapshot.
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

        // Aircraft position (flat-earth origin)
        var aircraftPos = new Vec3(0.0, 0.0, altM);

        // Aircraft velocity vector (used for directivity)
        var trackRad    = trackDeg * Math.PI / 180.0;
        var aircraftVel = new Vec3(
            groundSpeedMps * Math.Sin(trackRad),
            groundSpeedMps * Math.Cos(trackRad),
            0.0);

        // Wind vector from meteo
        var windVec = BuildWindVec(meteo);

        // radiiMetersByThresh[tIdx][azIdx]
        var radii = new double[ThresholdsDb.Length][];
        for (var t = 0; t < ThresholdsDb.Length; t++)
            radii[t] = new double[count];

        for (var azIdx = 0; azIdx < count; azIdx++)
        {
            var azDeg = azIdx * aziStep;
            var azRad = azDeg * Math.PI / 180.0;

            // Unit direction from aircraft projected down to ground
            var dx = Math.Sin(azRad);  // East component
            var dy = Math.Cos(azRad);  // North component

            // For each threshold (outermost first = lowest dB = largest radius)
            double prevMaxR = RMax_m;
            for (var tIdx = 0; tIdx < ThresholdsDb.Length; tIdx++)
            {
                var targetDb = (double)ThresholdsDb[tIdx];

                // Binary search for r such that SPL(r) ≈ targetDb
                var r = BinarySearchRadius(
                    aircraftPos, aircraftVel, dx, dy,
                    acParams, windVec, targetDb,
                    RMin_m, prevMaxR);

                // Monotonicity repair: r_70 ≤ r_60 ≤ r_50 ≤ r_40
                r = Math.Min(r, prevMaxR);
                prevMaxR = r;

                radii[tIdx][azIdx] = r;
            }
        }

        return new FootprintProfileDto(
            AzimuthStepDeg:      aziStep,
            ThresholdsDb:        ThresholdsDb,
            RadiiMetersByThresh: radii,
            ProfileAltitudeFt:   altBucketFt,
            ComputedAtUtc:       DateTime.UtcNow,
            CacheKey:            cacheKey
        );
    }

    /// <summary>
    /// Binary search: finds the ground distance r such that
    /// SPL(aircraft at (0,0,alt), receiver at (r·dx, r·dy, ReceiverHeight_m)) ≈ targetDb.
    ///
    /// SPL decreases with distance, so we search for the crossing point.
    /// Returns RMin_m when the SPL never drops to targetDb within [rMin, rMax]
    /// (i.e. the entire area is louder than targetDb — footprint extends beyond rMax).
    /// Returns rMax when SPL at rMin is already below targetDb
    /// (i.e. the aircraft is too quiet — no footprint).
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
        double                     rMax)
    {
        // Evaluate SPL at rMin and rMax to bracket correctly.
        var splAtMin = EvalSpl(aircraftPos, aircraftVel, dx, dy, rMin, acParams, windVec);
        var splAtMax = EvalSpl(aircraftPos, aircraftVel, dx, dy, rMax, acParams, windVec);

        // If the entire range is above threshold: return rMax (footprint wider than rMax)
        if (splAtMax >= targetDb) return rMax;
        // If even at minimum distance SPL is already below threshold: no footprint zone
        if (splAtMin <= targetDb) return rMin;

        // Standard binary search for crossing (SPL = targetDb)
        var lo = rMin;
        var hi = rMax;

        for (var iter = 0; iter < MaxBinarySearchIter; iter++)
        {
            if (hi - lo < BinarySearchTol_m) break;

            var mid     = 0.5 * (lo + hi);
            var splMid  = EvalSpl(aircraftPos, aircraftVel, dx, dy, mid, acParams, windVec);

            if (splMid >= targetDb)
                lo = mid;   // too close — SPL still above threshold
            else
                hi = mid;   // too far — SPL already below threshold
        }

        return 0.5 * (lo + hi);
    }

    /// <summary>
    /// Evaluate SPL at a receiver placed at ground distance r in direction (dx, dy).
    /// </summary>
    private static double EvalSpl(
        Vec3                       aircraftPos,
        Vec3                       aircraftVel,
        double                     dx,
        double                     dy,
        double                     r,
        AircraftAcousticParameters acParams,
        Vec3                       windVec)
    {
        var receiverPos = new Vec3(r * dx, r * dy, ReceiverHeight_m);

        return AircraftNoiseModel.ComputeAircraftNoiseAtReceiver(
            aircraftPos, aircraftVel, receiverPos,
            acParams.Lw_dB,
            acParams.Alpha_dB_per_m,
            acParams.GroundAbsCoeff,
            windVec,
            acParams.DirectivityMax_dB,
            acParams.ComputationMode,
            acParams.ReferenceDistance_m ?? 1.0);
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








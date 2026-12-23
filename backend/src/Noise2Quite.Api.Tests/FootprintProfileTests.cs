using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

// ─────────────────────────────────────────────────────────────────────────────
//  FootprintProfileService — unit tests
//
//  Covers:
//    1. Cache hit / miss for altitude shifts < AltitudeBucketFt vs ≥ AltitudeBucketFt
//    2. Monotonic radii ordering (r70 ≤ r60 ≤ r50 ≤ r40)
//    3. Stable deterministic output for same seed inputs
//    4. Outer radii larger than inner radii
//    5. Profile altitude bucket quantisation (300 ft bucket, AwayFromZero rounding)
//    6. Explicit boundary cases for 300 ft step
//    7. IsProfileStillValid threshold
//    8. High-altitude handling (up to 10 000 ft)
//    9. Same levels as the stations
// ─────────────────────────────────────────────────────────────────────────────

public class FootprintProfileTests
{
    // ── Shared helpers ────────────────────────────────────────────────────────

    private static FootprintProfileService CreateService()
        => new FootprintProfileService(
            NullLogger<FootprintProfileService>.Instance);

    /// <summary>Typical B737 acoustic parameters (CalibratedEpnDbMode, takeoff phase).</summary>
    private static AircraftAcousticParameters TypicalParams(string? id = "TEST") =>
        new AircraftAcousticParameters
        {
            AircraftId          = id,
            // Use a realistic Lw so the 40 dB footprint stays < RMax (80 km).
            // At 3000 ft (≈914 m) altitude, a B737-class takeoff level of ~155 dB
            // typically has a 40 dB boundary at 15–25 km.
            Lw_dB               = 155.0,
            ComputationMode     = NoiseComputationMode.CalibratedEpnDbMode,
            ReferenceDistance_m = AircraftAcousticCalibrator.TakeoffRef_m,
        };

    /// <summary>
    /// Mirrors the production bucketing logic: rounds to the nearest
    /// <see cref="FootprintProfileService.AltitudeBucketFt"/> step using
    /// <see cref="MidpointRounding.AwayFromZero"/>, then clamps to
    /// <see cref="FootprintProfileService.MaxProfileAltitudeFt"/>.
    ///
    /// Use this helper in every test instead of magic numbers so that
    /// a future constant change keeps the tests consistent automatically.
    /// </summary>
    private static int Bucketize(double altFt)
    {
        var step = FootprintProfileService.AltitudeBucketFt;
        var max  = FootprintProfileService.MaxProfileAltitudeFt;
        // Clamp input first (matches production)
        altFt = Math.Clamp(altFt, 0.0, max);
        var raw = (int)Math.Round(altFt / step, MidpointRounding.AwayFromZero) * step;
        return Math.Min(raw, max);
    }

    // ── 1. Cache — hit and miss ────────────────────────────────────────────────

    [Fact]
    public void GetOrCompute_ReturnsCachedProfile_WhenSameInputs()
    {
        var svc = CreateService();
        var p   = TypicalParams();

        var first  = svc.GetOrCompute(p, altitudeFt: 3000.0, meteo: null);
        var second = svc.GetOrCompute(p, altitudeFt: 3000.0, meteo: null);

        second.Should().BeSameAs(first,
            because: "identical inputs must return the cached instance");
    }

    [Theory]
    // alt1 = 3000 ft → bucket 3000 (covers 2851–3150 with AwayFromZero rounding).
    // alt2 must also map to bucket 3000.
    // 2851 rounds to 3000 (2851/300 = 9.503 → 10 × 300 = 3000).
    // 3149 rounds to 3000 (3149/300 = 10.497 → 10 × 300 = 3000).
    // 3150 rounds to 3300 (midpoint, AwayFromZero) — do NOT use.
    [InlineData(3000.0, 3149.0)]   // upper edge of bucket 3000
    [InlineData(3000.0, 2851.0)]   // lower edge of bucket 3000
    public void GetOrCompute_ReturnsCached_ForSmallAltitudeShift(double alt1Ft, double alt2Ft)
    {
        var svc = CreateService();
        var p   = TypicalParams();

        var first  = svc.GetOrCompute(p, alt1Ft, meteo: null);
        var second = svc.GetOrCompute(p, alt2Ft, meteo: null);

        // Both should use the same altitude bucket → same cache key → same object
        second.CacheKey.Should().Be(first.CacheKey,
            because: $"alt1={alt1Ft} and alt2={alt2Ft} must share bucket " +
                     $"{Bucketize(alt1Ft)} (step={FootprintProfileService.AltitudeBucketFt} ft)");
    }

    [Theory]
    // Altitudes that cross a bucket boundary → different cache keys.
    [InlineData(3000.0, 3000.0 + FootprintProfileService.AltitudeBucketFt)]   // exactly +1 bucket
    [InlineData(3000.0, 3000.0 - FootprintProfileService.AltitudeBucketFt)]   // exactly −1 bucket
    [InlineData(3150.0, 3150.0 + FootprintProfileService.AltitudeBucketFt + 1)] // crosses boundary
    public void GetOrCompute_ReturnsNewProfile_ForLargeAltitudeShift(double alt1Ft, double alt2Ft)
    {
        var svc = CreateService();
        var p   = TypicalParams();

        var first  = svc.GetOrCompute(p, alt1Ft, meteo: null);
        var second = svc.GetOrCompute(p, alt2Ft, meteo: null);

        second.CacheKey.Should().NotBe(first.CacheKey,
            because: $"altitude shift {alt2Ft - alt1Ft:F1} ft crosses a {FootprintProfileService.AltitudeBucketFt} ft bucket boundary");
    }

    // ── 2. Altitude bucket quantisation ──────────────────────────────────────

    /// <summary>
    /// Parameterised test verifying that the produced ProfileAltitudeFt matches
    /// the expected bucket for a range of inputs around the 300 ft step.
    ///
    /// Expected values are computed by the shared <see cref="Bucketize"/> helper
    /// so they automatically track the production constant.
    /// </summary>
    [Theory]
    // boundary pairs: (input, expected bucket via Bucketize)
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(149)]
    [InlineData(150)]
    [InlineData(151)]
    [InlineData(299)]
    [InlineData(300)]
    [InlineData(301)]
    [InlineData(449)]
    [InlineData(450)]
    [InlineData(3000)]
    [InlineData(3149)]
    [InlineData(3150)]
    [InlineData(3299)]
    [InlineData(3300)]
    [InlineData(9750)]
    [InlineData(9850)]
    [InlineData(9900)]
    [InlineData(9950)]
    [InlineData(9999)]
    [InlineData(10000)]
    public void ProfileAltitudeFt_IsQuantisedCorrectly(int altFt)
    {
        var svc            = CreateService();
        var profile        = svc.GetOrCompute(TypicalParams(), altFt, meteo: null);
        var expectedBucket = Bucketize(altFt);

        profile.ProfileAltitudeFt.Should().Be(expectedBucket,
            because: $"altitude {altFt} ft must be bucketed to {expectedBucket} ft " +
                     $"(step={FootprintProfileService.AltitudeBucketFt} ft, AwayFromZero)");
    }

    // ── 3. Explicit 300 ft boundary cases ────────────────────────────────────

    // These hard-coded expectations serve as a pinning safety net in addition
    // to the data-driven test above.  If the constant changes, update ONLY the
    // right-hand column here (or better: delete and rely solely on the theory above).
    [Theory]
    [InlineData(0,     0)]      // zero → bucket 0
    [InlineData(149,   0)]      // below midpoint 150 → rounds down to 0
    [InlineData(150,   300)]    // exact midpoint → AwayFromZero rounds UP to 300
    [InlineData(151,   300)]    // just above midpoint → 300
    [InlineData(299,   300)]    // just below next bucket → still 300
    [InlineData(300,   300)]    // exact bucket boundary → 300
    [InlineData(449,   300)]    // below midpoint 450 → stays at 300
    [InlineData(450,   600)]    // exact midpoint → AwayFromZero rounds UP to 600
    [InlineData(451,   600)]    // just above midpoint → 600
    [InlineData(9750,  9900)]   // 9750 = midpoint between 9600 and 9900 → rounds UP to 9900
    [InlineData(9849,  9900)]   // 9849/300 = 32.83 → rounds to 33 × 300 = 9900
    [InlineData(9850,  9900)]   // 9850/300 = 32.83 → rounds to 33 × 300 = 9900
    [InlineData(9900,  9900)]   // 9900/300 = 33 exactly → 9900
    [InlineData(9999,  9900)]   // 9999/300 = 33.33 → rounds to 33 × 300 = 9900
    [InlineData(10000, 9900)]   // clamped to 10000; 10000/300 = 33.33 → 33 × 300 = 9900
    public void ProfileAltitudeFt_ExplicitBoundaries(int inputFt, int expectedBucketFt)
    {
        // NOTE: 10 000 ft is not divisible by 300.
        // 300 × 33 = 9 900 ft is the highest bucket ≤ 10 000 ft.
        // Inputs of 9 751 ft and above all round to 9 900 (never to 10 200)
        // because 9 750 is the midpoint between 9 600 and 9 900 (rounds up to 9 900),
        // and inputs above 9 750 are even closer to 9 900.
        // The Math.Min(..., MaxProfileAltitudeFt) clamp is a safety net that is
        // never actually triggered for any input ≤ 10 000 ft with a 300 ft step.
        var svc            = CreateService();
        var profile        = svc.GetOrCompute(TypicalParams(), inputFt, meteo: null);
        var verifiedExpect = Bucketize(inputFt);

        // The explicit expectedBucketFt must match our helper — if not, the
        // test data itself is wrong, not the production code.
        verifiedExpect.Should().Be(expectedBucketFt,
            because: $"test data self-check: Bucketize({inputFt}) should be {expectedBucketFt}");

        profile.ProfileAltitudeFt.Should().Be(expectedBucketFt,
            because: $"altitude {inputFt} ft must be bucketed to {expectedBucketFt} ft");
    }

    // ── 4. Monotonic radii ordering ───────────────────────────────────────────

    [Fact]
    public void Radii_AreMonotonic_PerAzimuth()
    {
        var svc     = CreateService();
        var profile = svc.GetOrCompute(TypicalParams(), altitudeFt: 3000.0, meteo: null);

        var count = profile.RadiiMetersByThresh[0].Length;
        for (var azIdx = 0; azIdx < count; azIdx++)
        {
            var r40 = profile.RadiiMetersByThresh[0][azIdx];
            var r50 = profile.RadiiMetersByThresh[1][azIdx];
            var r60 = profile.RadiiMetersByThresh[2][azIdx];
            var r70 = profile.RadiiMetersByThresh[3][azIdx];

            r40.Should().BeGreaterThanOrEqualTo(r50,
                because: $"r40 ≥ r50 at azimuth index {azIdx}");
            r50.Should().BeGreaterThanOrEqualTo(r60,
                because: $"r50 ≥ r60 at azimuth index {azIdx}");
            r60.Should().BeGreaterThanOrEqualTo(r70,
                because: $"r60 ≥ r70 at azimuth index {azIdx}");
        }
    }

    // ── 5. Outer radii larger than inner radii ────────────────────────────────

    [Fact]
    public void OuterRadius_IsLargerThan_InnerRadius_OnAverage()
    {
        var svc     = CreateService();
        var profile = svc.GetOrCompute(TypicalParams(), altitudeFt: 3000.0, meteo: null);

        var avgR40 = profile.RadiiMetersByThresh[0].Average();
        var avgR70 = profile.RadiiMetersByThresh[3].Average();

        avgR40.Should().BeGreaterThanOrEqualTo(avgR70,
            because: "the 40 dB contour must be at least as wide as the 70 dB contour on average");
    }

    // ── 6. Deterministic output ───────────────────────────────────────────────

    [Fact]
    public void TwoComputations_ProduceIdenticalProfiles_ForSameInputs()
    {
        // Two independent service instances → no shared cache
        var svc1 = CreateService();
        var svc2 = CreateService();
        var p    = TypicalParams();

        var prof1 = svc1.GetOrCompute(p, altitudeFt: 5000.0, meteo: null);
        var prof2 = svc2.GetOrCompute(p, altitudeFt: 5000.0, meteo: null);

        prof1.ProfileAltitudeFt.Should().Be(prof2.ProfileAltitudeFt);
        prof1.AzimuthStepDeg.Should().Be(prof2.AzimuthStepDeg);
        prof1.ThresholdsDb.Should().Equal(prof2.ThresholdsDb);

        for (var t = 0; t < prof1.ThresholdsDb.Length; t++)
        {
            for (var az = 0; az < prof1.RadiiMetersByThresh[t].Length; az++)
            {
                prof1.RadiiMetersByThresh[t][az]
                    .Should().BeApproximately(prof2.RadiiMetersByThresh[t][az], 1.0,
                        because: $"threshold[{t}] azimuth[{az}] must be deterministic");
            }
        }
    }

    // ── 7. Positive radii ─────────────────────────────────────────────────────

    [Fact]
    public void AllRadii_ArePositive()
    {
        var svc     = CreateService();
        var profile = svc.GetOrCompute(TypicalParams(), altitudeFt: 3000.0, meteo: null);

        foreach (var threshRow in profile.RadiiMetersByThresh)
        {
            foreach (var r in threshRow)
            {
                r.Should().BePositive(because: "all footprint radii must be > 0");
                double.IsFinite(r).Should().BeTrue(because: "all radii must be finite");
            }
        }
    }

    // ── 8. Azimuth step consistency ───────────────────────────────────────────

    [Fact]
    public void RadiiArrayLength_MatchesAzimuthStep()
    {
        var svc     = CreateService();
        var profile = svc.GetOrCompute(TypicalParams(), altitudeFt: 3000.0, meteo: null);

        var expectedCount = (int)Math.Round(360.0 / profile.AzimuthStepDeg);
        foreach (var row in profile.RadiiMetersByThresh)
        {
            row.Length.Should().Be(expectedCount,
                because: $"azimuth step {profile.AzimuthStepDeg}° → {expectedCount} samples");
        }
    }

    // ── 9. Cache.Clear() works ────────────────────────────────────────────────

    [Fact]
    public void ClearCache_ForcesRecomputation()
    {
        var svc  = CreateService();
        var p    = TypicalParams();
        var alt  = 3000.0;

        var before = svc.GetOrCompute(p, alt, meteo: null);
        svc.ClearCache();
        var after = svc.GetOrCompute(p, alt, meteo: null);

        after.Should().NotBeSameAs(before,
            because: "after ClearCache() the profile must be recomputed");
        after.CacheKey.Should().Be(before.CacheKey,
            because: "the cache key algorithm must be deterministic");
    }

    // ── 10. IsProfileStillValid helper ────────────────────────────────────────

    // The threshold for re-validation is < AltitudeBucketFt (exclusive).
    // We reference the constant rather than hard-coding 300 so the test
    // stays correct if the constant changes again.
    private const int _B = FootprintProfileService.AltitudeBucketFt;

    [Theory]
    [InlineData(3000, 3000,      true)]    // exact match → valid
    [InlineData(3000, 3000 + _B - 1, true)]    // +299 ft → still valid (< threshold)
    [InlineData(3000, 3000 + _B, false)]   // +300 ft → invalid (= threshold, exclusive <)
    [InlineData(3000, 3000 - _B + 1, true)]    // −299 ft → still valid
    [InlineData(3000, 3000 - _B, false)]   // −300 ft → invalid
    public void IsProfileStillValid_RespectsThreshold(
        int profileAltFt, double currentAltFt, bool expected)
    {
        var dummy = new FootprintProfileDto(
            AzimuthStepDeg:      2.0,
            ThresholdsDb:        [40, 50, 60, 70],
            RadiiMetersByThresh: [],
            ProfileAltitudeFt:   profileAltFt,
            ComputedAtUtc:       DateTime.UtcNow,
            CacheKey:            "test"
        );

        FootprintProfileService.IsProfileStillValid(dummy, currentAltFt)
            .Should().Be(expected,
                because: $"profileAltFt={profileAltFt}, currentAltFt={currentAltFt}, " +
                         $"threshold=AltitudeBucketFt={_B}");
    }

    // ── 11. Orientation: body-frame azimuth ────────────────────────

    [Fact]
    public void OrientationMode_IsBodyFrame()
    {
        var svc     = CreateService();
        var profile = svc.GetOrCompute(TypicalParams(), altitudeFt: 3000.0, meteo: null);

        profile.OrientationMode.Should().Be("body-frame",
            because: "profile must be expressed in aircraft body frame (az0=nose, az180=tail)");
    }

    [Fact]
    public void BodyFrame_Azimuth0IsFront_Azimuth90IsRight_Azimuth180IsRear()
    {
        // During the takeoff roll the noise is weakest straight behind and strongest
        // 120° from the nose, the same on both sides.
        var svc     = CreateService();
        var params_ = new AircraftAcousticParameters
        {
            AircraftId          = "ORIENT-TEST",
            // 737-800 at full power; louder values saturate the search window.
            Lw_dB               = 81.7,
            ComputationMode     = NoiseComputationMode.CalibratedEpnDbMode,
            ReferenceDistance_m = AircraftAcousticCalibrator.TakeoffRef_m,
            RollDirectivity     = 1.0,
        };

        var profile = svc.GetOrCompute(params_, altitudeFt: 0.0, meteo: null);

        // Azimuth step 2° → azimuth 0° is index 0, azimuth 180° is index 90
        var aziStep   = profile.AzimuthStepDeg;
        var noseIdx   = 0;
        var tailIdx   = (int)Math.Round(180.0 / aziStep);

        // The 70 dB contour is close enough for the directivity to be at full strength.
        double R70(int idx) => profile.RadiiMetersByThresh[3][idx];

        R70(tailIdx).Should().BeLessThan(R70(noseIdx) * 0.7);
        R70((int)(120 / aziStep)).Should().BeGreaterThan(R70((int)(90 / aziStep)));
        R70((int)(240 / aziStep)).Should().BeApproximately(R70((int)(120 / aziStep)), 1);
    }

    [Fact]
    public void BodyFrame_AzimuthHeadingConversion_EastFlyingAircraft()
    {
        const double headingDeg = 90.0;  // East
        const double headingRad = headingDeg * Math.PI / 180.0;

        const double az180Rad = 180.0 * Math.PI / 180.0;
        var sinA = Math.Sin(az180Rad);  // 0
        var cosA = Math.Cos(az180Rad);  // -1

        var cosH    = Math.Cos(headingRad);
        var sinH    = Math.Sin(headingRad);
        var dxWorld = sinA * cosH + cosA * sinH;
        var dyWorld = cosA * cosH - sinA * sinH;

        dxWorld.Should().BeApproximately(-1.0, 0.001,
            because: "East-flying aircraft body-frame tail (az=180°) must map to West in world");
        dyWorld.Should().BeApproximately(0.0, 0.001,
            because: "East-flying aircraft body-frame tail (az=180°) has no North component");
    }

    // ── 12. High-altitude handling (up to 10 000 ft) ─────────────────────────

    [Theory]
    [InlineData(8100)]
    [InlineData(9000)]
    [InlineData(9300)]
    public void HighAltitude_ProfileReturnsValidRadii(int altFt)
    {
        var svc            = CreateService();
        var profile        = svc.GetOrCompute(TypicalParams(), altitudeFt: altFt, meteo: null);
        var expectedBucket = Bucketize(altFt);

        profile.ProfileAltitudeFt.Should().Be(expectedBucket,
            because: $"altitude {altFt} ft must bucket to {expectedBucket} ft");

        foreach (var row in profile.RadiiMetersByThresh)
        foreach (var r in row)
        {
            double.IsFinite(r).Should().BeTrue(because: $"radii at {altFt} ft must be finite");
            r.Should().BePositive(because: $"radii at {altFt} ft must be > 0");
        }
    }

    [Fact]
    public void AltitudeBeyond10000ft_IsClamped()
    {
        var svc    = CreateService();
        var at10k  = svc.GetOrCompute(TypicalParams(), altitudeFt: 10_000.0, meteo: null);
        var at12k  = svc.GetOrCompute(TypicalParams(), altitudeFt: 12_000.0, meteo: null);

        // Both should resolve to the same altitude bucket
        at12k.ProfileAltitudeFt.Should().Be(at10k.ProfileAltitudeFt,
            because: "altitude above 10 000 ft should be clamped to the 10 000 ft ceiling");
        at12k.CacheKey.Should().Be(at10k.CacheKey,
            because: "clamped altitude must produce the same cache key");
    }

    [Fact]
    public void MaxAltitudeBucket_NeverExceedsMaxProfileAltitudeFt()
    {
        // 10 000 ft is not divisible by 300; raw bucket would be 10 200 ft.
        // Production clamps it to MaxProfileAltitudeFt.
        var svc     = CreateService();
        var profile = svc.GetOrCompute(TypicalParams(), altitudeFt: 10_000.0, meteo: null);

        profile.ProfileAltitudeFt.Should().BeLessThanOrEqualTo(
            FootprintProfileService.MaxProfileAltitudeFt,
            because: "ProfileAltitudeFt must never exceed MaxProfileAltitudeFt");
    }

    [Fact]
    public void HighAltitude_RadiiAreMonotonic()
    {
        var svc     = CreateService();
        var profile = svc.GetOrCompute(TypicalParams(), altitudeFt: 9_900.0, meteo: null);

        var count = profile.RadiiMetersByThresh[0].Length;
        for (var azIdx = 0; azIdx < count; azIdx++)
        {
            var r40 = profile.RadiiMetersByThresh[0][azIdx];
            var r50 = profile.RadiiMetersByThresh[1][azIdx];
            var r60 = profile.RadiiMetersByThresh[2][azIdx];
            var r70 = profile.RadiiMetersByThresh[3][azIdx];

            r40.Should().BeGreaterThanOrEqualTo(r50,
                because: $"r40 ≥ r50 at azimuth index {azIdx} for ~9900 ft");
            r50.Should().BeGreaterThanOrEqualTo(r60,
                because: $"r50 ≥ r60 at azimuth index {azIdx} for ~9900 ft");
            r60.Should().BeGreaterThanOrEqualTo(r70,
                because: $"r60 ≥ r70 at azimuth index {azIdx} for ~9900 ft");
        }
    }

    // ── 13. Footprint and stations use the same model ─────────────────────────

    [Theory]
    [InlineData(600,  0,   false)]
    [InlineData(3000, 0,   false)]
    [InlineData(3000, 65,  false)]
    [InlineData(3000, 245, true)]
    public void StationOnAContour_HasTheLevelOfThatContour(double heightFt, double track, bool climb)
    {
        var source  = new AircraftAcousticParameters
        {
            Lw_dB = 73.3, ReferenceDistance_m = 120, ComputationMode = NoiseComputationMode.CalibratedEpnDbMode,
            ClimbDirectivity = climb ? 1 : 0,
        };
        var meteo   = new Meteo { Temperature_C = 6, RelativeHumidity_pct = 85 };
        var profile = CreateService().GetOrCompute(source, heightFt, meteo, speed_mps: 80, verticalRate_mps: 8);
        const double lat = 50.46, lon = 4.45, metresPerDeg = 6_371_000.0 * Math.PI / 180.0;
        var aircraft = new AircraftSnapshotState
        {
            LatDeg = lat, LonDeg = lon, Alt_m = profile.ProfileAltitudeFt * 0.3048, GroundSpeed_mps = 80, Track_deg = track, VerticalRate_mps = 8,
        };

        for (var az = 0; az < 360; az += 30)
        {
            var r        = profile.RadiiMetersByThresh[0][(int)(az / profile.AzimuthStepDeg)];
            var receiver = new Receiver
            {
                Id       = "R",
                LatDeg   = lat + r * Math.Cos((az + track) * Math.PI / 180) / metresPerDeg,
                LonDeg   = lon + r * Math.Sin((az + track) * Math.PI / 180) / (metresPerDeg * Math.Cos(lat * Math.PI / 180)),
                Height_m = VirtualNoiseComputerService.ReceiverHeight_m,
            };
            AircraftNoiseModel.ComputeVirtualNoiseSnapshot(source, aircraft, receiver, meteo).Lp_dB
                .Should().BeApproximately(profile.ThresholdsDb[0], 0.1, $"azimuth {az}, radius {r:F0} m");
        }
    }
}




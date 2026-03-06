using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

// ─────────────────────────────────────────────────────────────────────────────
//  FootprintProfileService — unit tests
//
//  Covers:
//    1. Cache hit / miss for altitude shifts < 1000 ft vs ≥ 1000 ft
//    2. Monotonic radii ordering (r70 ≤ r60 ≤ r50 ≤ r40)
//    3. Stable deterministic output for same seed inputs
//    4. Outer radii larger than inner radii
//    5. Profile altitude bucket quantisation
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
            DirectivityMax_dB   = 6.0,
            Alpha_dB_per_m      = 0.0005,
            GroundAbsCoeff      = 0.7,
        };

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
    // alt bucket = round(alt/1000)*1000
    // 3000 → bucket 3000; 3499 → bucket 3000 (both in bucket 3000)
    [InlineData(3000.0, 3499.0)]   // +499 ft — same bucket (3000), cache hit
    [InlineData(3000.0, 2501.0)]   // −499 ft — same bucket (3000), cache hit
    public void GetOrCompute_ReturnsCached_ForSmallAltitudeShift(double alt1Ft, double alt2Ft)
    {
        var svc = CreateService();
        var p   = TypicalParams();

        var first  = svc.GetOrCompute(p, alt1Ft, meteo: null);
        var second = svc.GetOrCompute(p, alt2Ft, meteo: null);

        // Both should use the same altitude bucket → same cache key → same object
        second.CacheKey.Should().Be(first.CacheKey,
            because: $"altitude shift {alt2Ft - alt1Ft:F1} ft < 1000 ft stays in the same bucket");
    }

    [Theory]
    [InlineData(3000.0, 4000.0)]    // exactly +1000 ft → different bucket
    [InlineData(3000.0, 2000.0)]    // exactly −1000 ft → different bucket
    [InlineData(3500.0, 4501.0)]    // +1001 ft → different bucket
    public void GetOrCompute_ReturnsNewProfile_ForLargeAltitudeShift(double alt1Ft, double alt2Ft)
    {
        var svc = CreateService();
        var p   = TypicalParams();

        var first  = svc.GetOrCompute(p, alt1Ft, meteo: null);
        var second = svc.GetOrCompute(p, alt2Ft, meteo: null);

        second.CacheKey.Should().NotBe(first.CacheKey,
            because: $"altitude shift {alt2Ft - alt1Ft:F1} ft ≥ 1000 ft must use a different bucket");
    }

    // ── 2. Altitude bucket quantisation ──────────────────────────────────────

    [Theory]
    [InlineData(3000)]
    [InlineData(3499)]
    [InlineData(3500)]
    [InlineData(3999)]
    public void ProfileAltitudeFt_IsQuantisedTo1000FtBucket(int altFt)
    {
        var svc     = CreateService();
        var profile = svc.GetOrCompute(TypicalParams(), altFt, meteo: null);

        var expectedBucket = (int)Math.Round(altFt / 1000.0) * 1000;
        profile.ProfileAltitudeFt.Should().Be(expectedBucket,
            because: $"altitude {altFt} ft must be bucketed to nearest 1000 ft = {expectedBucket}");
    }

    // ── 3. Monotonic radii ordering ───────────────────────────────────────────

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

    // ── 4. Outer radii larger than inner radii ────────────────────────────────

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

    // ── 5. Deterministic output ───────────────────────────────────────────────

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

    // ── 6. Positive radii ─────────────────────────────────────────────────────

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

    // ── 7. Azimuth step consistency ───────────────────────────────────────────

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

    // ── 8. Cache.Clear() works ────────────────────────────────────────────────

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

    // ── 9. IsProfileStillValid helper ────────────────────────────────────────

    [Theory]
    [InlineData(3000, 3000, true)]    // exact match → valid
    [InlineData(3000, 3900, true)]    // +900 ft → still valid
    [InlineData(3000, 4000, false)]   // +1000 ft → invalid
    [InlineData(3000, 2100, true)]    // −900 ft → still valid
    [InlineData(3000, 2000, false)]   // −1000 ft → invalid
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
                because: $"profileAltFt={profileAltFt}, currentAltFt={currentAltFt}");
    }

    // ── 10. Rear-bias orientation: body-frame azimuth ────────────────────────

    [Fact]
    public void OrientationMode_IsBodyFrameRearBiased()
    {
        var svc     = CreateService();
        var profile = svc.GetOrCompute(TypicalParams(), altitudeFt: 3000.0, meteo: null);

        profile.OrientationMode.Should().Be("body-frame rear-biased",
            because: "profile must be expressed in aircraft body frame (az0=nose, az180=tail)");
    }

    [Fact]
    public void BodyFrame_Azimuth0IsFront_Azimuth90IsRight_Azimuth180IsRear()
    {
        // In body frame with directivity (rear-biased), the radii at azimuth 180°
        // (tail) should be on average larger than at azimuth 0° (nose).
        var svc     = CreateService();
        var params_ = new AircraftAcousticParameters
        {
            AircraftId          = "ORIENT-TEST",
            Lw_dB               = 155.0,
            ComputationMode     = NoiseComputationMode.CalibratedEpnDbMode,
            ReferenceDistance_m = AircraftAcousticCalibrator.TakeoffRef_m,
            DirectivityMax_dB   = 12.0,    // strong directivity to make the test decisive
            Alpha_dB_per_m      = 0.0005,
            GroundAbsCoeff      = 0.7,
        };

        var profile = svc.GetOrCompute(params_, altitudeFt: 3000.0, meteo: null);

        // Azimuth step 2° → azimuth 0° is index 0, azimuth 180° is index 90
        var aziStep   = profile.AzimuthStepDeg;
        var noseIdx   = 0;
        var tailIdx   = (int)Math.Round(180.0 / aziStep);

        // For the 40 dB contour (outermost, most sensitive to directivity):
        var r40AtNose = profile.RadiiMetersByThresh[0][noseIdx];
        var r40AtTail = profile.RadiiMetersByThresh[0][tailIdx];

        r40AtTail.Should().BeGreaterThan(r40AtNose,
            because: "rear-biased directivity: footprint must extend farther behind (az=180°) than in front (az=0°)");
    }

    [Fact]
    public void BodyFrame_AzimuthHeadingConversion_EastFlyingAircraft()
    {
        // Scenario: aircraft flying East (heading = 90°).
        // Body-frame az=180° (tail, pointing West) should have the largest radii.
        // The frontend rotates by heading (90°):
        //   World East = body sin(az)*cos(H) + cos(az)*sin(H)
        //   at az=180°: sin(180°)=0, cos(180°)=-1
        //     East_world = 0*cos(90°) + (-1)*sin(90°) = -1  → pointing West ✓
        // This test validates the azimuth → heading conversion math.

        const double headingDeg = 90.0;  // East
        const double headingRad = headingDeg * Math.PI / 180.0;

        // az=180° body-frame unit vector: (sin(180°), cos(180°)) = (0, -1) body
        const double az180Deg = 180.0;
        const double az180Rad = az180Deg * Math.PI / 180.0;
        var sinA = Math.Sin(az180Rad);  // 0
        var cosA = Math.Cos(az180Rad);  // -1

        // Rotate to world frame
        var cosH   = Math.Cos(headingRad);
        var sinH   = Math.Sin(headingRad);
        var dxWorld = sinA * cosH + cosA * sinH;  // East: 0*0 + (-1)*1 = -1 (West)
        var dyWorld = cosA * cosH - sinA * sinH;  // North: (-1)*0 - 0*1 = 0

        dxWorld.Should().BeApproximately(-1.0, 0.001,
            because: "East-flying aircraft body-frame tail (az=180°) must map to West in world");
        dyWorld.Should().BeApproximately(0.0, 0.001,
            because: "East-flying aircraft body-frame tail (az=180°) has no North component");
    }

    // ── 11. High-altitude handling (up to 10 000 ft) ─────────────────────────

    [Theory]
    [InlineData(8000)]
    [InlineData(9000)]
    [InlineData(10000)]
    public void HighAltitude_ProfileReturnsValidRadii(int altFt)
    {
        var svc     = CreateService();
        var profile = svc.GetOrCompute(TypicalParams(), altitudeFt: altFt, meteo: null);

        // At 8000–10000 ft profiles must still be computed and all radii must be finite
        profile.ProfileAltitudeFt.Should().Be(altFt,
            because: $"altitude {altFt} ft must be in its own bucket");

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
        // Altitude > 10 000 ft should be clamped to 10 000 ft
        var svc     = CreateService();
        var at10k   = svc.GetOrCompute(TypicalParams(), altitudeFt: 10_000.0, meteo: null);
        var at12k   = svc.GetOrCompute(TypicalParams(), altitudeFt: 12_000.0, meteo: null);

        // Both should resolve to the same altitude bucket (10 000 ft)
        at12k.ProfileAltitudeFt.Should().Be(at10k.ProfileAltitudeFt,
            because: "altitude above 10 000 ft should be clamped to 10 000 ft bucket");
        at12k.CacheKey.Should().Be(at10k.CacheKey,
            because: "clamped altitude must produce the same cache key");
    }

    [Fact]
    public void HighAltitude_RadiiAreMonotonic()
    {
        var svc     = CreateService();
        var profile = svc.GetOrCompute(TypicalParams(), altitudeFt: 10_000.0, meteo: null);

        var count = profile.RadiiMetersByThresh[0].Length;
        for (var azIdx = 0; azIdx < count; azIdx++)
        {
            var r40 = profile.RadiiMetersByThresh[0][azIdx];
            var r50 = profile.RadiiMetersByThresh[1][azIdx];
            var r60 = profile.RadiiMetersByThresh[2][azIdx];
            var r70 = profile.RadiiMetersByThresh[3][azIdx];

            r40.Should().BeGreaterThanOrEqualTo(r50,
                because: $"r40 ≥ r50 at azimuth index {azIdx} for 10000 ft");
            r50.Should().BeGreaterThanOrEqualTo(r60,
                because: $"r50 ≥ r60 at azimuth index {azIdx} for 10000 ft");
            r60.Should().BeGreaterThanOrEqualTo(r70,
                because: $"r60 ≥ r70 at azimuth index {azIdx} for 10000 ft");
        }
    }

    // ── 12. Ground absorption debug fields in profile ─────────────────────────

    [Fact]
    public void Profile_ContainsGroundAbsorptionDebugFields()
    {
        var svc     = CreateService();
        var profile = svc.GetOrCompute(TypicalParams(), altitudeFt: 3000.0, meteo: null);

        profile.GroundAbsorptionModelName.Should().Be("ramped",
            because: "new ramped model should be reported");
        profile.GroundAbsorptionD0_m.Should().BeGreaterThan(0,
            because: "d0 must be positive");
        profile.GroundAbsorptionAmax0_dB.Should().BeGreaterThan(0,
            because: "Amax0 must be positive");
        profile.GroundAbsorptionP.Should().BeGreaterThan(0,
            because: "p must be positive");

        // Check ground absorption samples
        profile.GroundAbsorptionSamples.Should().NotBeNull(
            because: "ground absorption samples must be computed");
        profile.GroundAbsorptionSamples!.At100m.Should().BeLessThan(
            profile.GroundAbsorptionSamples.At1000m,
            because: "attenuation increases with distance");
        profile.GroundAbsorptionSamples.At1000m.Should().BeLessThan(
            profile.GroundAbsorptionSamples.At8000m,
            because: "attenuation increases with distance");
    }
}







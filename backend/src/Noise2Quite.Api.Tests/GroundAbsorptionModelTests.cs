using FluentAssertions;
using Noise2Quite.Acoustics;

namespace Noise2Quite.Api.Tests;

// ─────────────────────────────────────────────────────────────────────────────
//  GroundAbsorptionModel — unit tests
//
//  Acceptance criteria from specification:
//    1. d=0     → A_ground ≈ 0 dB
//    2. d large → A_ground increases (positive trend)
//    3. same d  → lower altitude yields higher attenuation (bounded)
//    4. Finite, non-negative results for all valid inputs
//    5. High altitude → very small attenuation (physically: less ground interaction)
// ─────────────────────────────────────────────────────────────────────────────

public class GroundAbsorptionModelTests
{
    // ── 1. At d = 0, attenuation is (near) zero ──────────────────────────────

    [Fact]
    public void AtZeroDistance_AttenuationIsNearZero()
    {
        // w(0) = 1 − exp(0) = 0 → A_ground = 0
        var aGround = GroundAbsorptionModel.ComputeAttenuationDb(0.0, 300.0);
        aGround.Should().BeApproximately(0.0, 0.001,
            because: "ramp weight w(0) = 0 → no ground attenuation at source projection");
    }

    [Theory]
    [InlineData(0.0,    100.0)]
    [InlineData(0.0,    1000.0)]
    [InlineData(0.0,    3000.0)]
    public void AtZeroDistance_AnyAltitude_AttenuationIsZero(double d, double h)
    {
        var a = GroundAbsorptionModel.ComputeAttenuationDb(d, h);
        a.Should().Be(0.0, because: $"at d=0 m, h={h} m: w(0)=0 → A_ground=0");
    }

    // ── 2. Attenuation increases with distance ────────────────────────────────

    [Theory]
    [InlineData(300.0)]   // 300 m altitude
    [InlineData(1000.0)]  // 1000 m altitude
    [InlineData(3000.0)]  // ~10 000 ft
    public void AttenUation_IncreasesWithDistance(double altM)
    {
        var a100  = GroundAbsorptionModel.ComputeAttenuationDb(100.0,  altM);
        var a500  = GroundAbsorptionModel.ComputeAttenuationDb(500.0,  altM);
        var a1000 = GroundAbsorptionModel.ComputeAttenuationDb(1000.0, altM);
        var a5000 = GroundAbsorptionModel.ComputeAttenuationDb(5000.0, altM);

        a100.Should().BeLessThanOrEqualTo(a500,
            because: "attenuation must increase with distance (d=100 → 500)");
        a500.Should().BeLessThanOrEqualTo(a1000,
            because: "attenuation must increase with distance (d=500 → 1000)");
        a1000.Should().BeLessThanOrEqualTo(a5000,
            because: "attenuation must increase with distance (d=1000 → 5000)");
    }

    // ── 3. Lower altitude yields higher attenuation (same distance) ──────────

    [Theory]
    [InlineData(2000.0)]   // 2 km range — mid-field
    [InlineData(5000.0)]   // 5 km range — far field
    [InlineData(10_000.0)] // 10 km range — very far
    public void LowerAltitude_YieldsHigherAttenuation_SameDistance(double dMeters)
    {
        var aHigh = GroundAbsorptionModel.ComputeAttenuationDb(dMeters, 3000.0);  // ~10 000 ft
        var aMed  = GroundAbsorptionModel.ComputeAttenuationDb(dMeters, 1000.0);  // ~3 300 ft
        var aLow  = GroundAbsorptionModel.ComputeAttenuationDb(dMeters, 300.0);   // ~1 000 ft

        aHigh.Should().BeLessThanOrEqualTo(aMed,
            because: $"higher alt → less ground effect at d={dMeters} m");
        aMed.Should().BeLessThanOrEqualTo(aLow,
            because: $"lower alt → more ground effect at d={dMeters} m");
    }

    // ── 4. All results finite and non-negative ────────────────────────────────

    [Theory]
    [InlineData(0.0,      0.0)]
    [InlineData(100.0,    50.0)]
    [InlineData(1_000.0,  300.0)]
    [InlineData(5_000.0,  1_000.0)]
    [InlineData(20_000.0, 3_048.0)]   // 10 000 ft
    [InlineData(80_000.0, 3_048.0)]   // max search radius
    public void Result_IsFiniteAndNonNegative(double d, double h)
    {
        var a = GroundAbsorptionModel.ComputeAttenuationDb(d, h);
        double.IsFinite(a).Should().BeTrue(because: $"A_ground({d},{h}) must be finite");
        a.Should().BeGreaterThanOrEqualTo(0.0,
            because: "ground absorption is always non-negative (attenuation only)");
    }

    // ── 5. High altitude → negligible attenuation ────────────────────────────

    [Fact]
    public void VeryHighAltitude_GivesNegligibleAttenuation()
    {
        // At extreme altitude (e.g. 100 000 m) Amax(h) is very small:
        //   Amax = Amax0 * clamp01((h_ref/h)^p) = 9 * (1000/100000)^0.8 ≈ 0.22 dB
        // Combined with distance growth ≈ 0.78 at 5 km → total ≈ 0.17 dB.
        // This is negligible in practice (<0.5 dB), confirming the physical trend.
        var aVeryHigh = GroundAbsorptionModel.ComputeAttenuationDb(5000.0, 100_000.0);
        aVeryHigh.Should().BeLessThan(0.5,
            because: "at 100 km altitude, ground absorption should be negligible (< 0.5 dB)");

        // Verify it is indeed much smaller than at a realistic altitude
        var aLow = GroundAbsorptionModel.ComputeAttenuationDb(5000.0, 300.0);
        aVeryHigh.Should().BeLessThan(aLow,
            because: "very high altitude must have less attenuation than 300 m altitude");
    }

    // ── 6. SampleAtDistances produces consistent results ─────────────────────

    [Fact]
    public void SampleAtDistances_ConsistentWithDirectComputation()
    {
        const double altM = 1000.0;
        var samples = GroundAbsorptionModel.SampleAtDistances(altM);

        samples.At100m.Should().BeApproximately(
            GroundAbsorptionModel.ComputeAttenuationDb(100.0, altM), 0.001);
        samples.At1000m.Should().BeApproximately(
            GroundAbsorptionModel.ComputeAttenuationDb(1_000.0, altM), 0.001);
        samples.At8000m.Should().BeApproximately(
            GroundAbsorptionModel.ComputeAttenuationDb(8_000.0, altM), 0.001);
    }

    // ── 7. Configurable constants change the model ───────────────────────────

    [Fact]
    public void CustomConfig_AffectsAttenuation()
    {
        // Larger Amax0 → larger attenuation at same distance
        var defaultCfg = new GroundAbsorptionConfig();
        var strongCfg  = new GroundAbsorptionConfig { Amax0_dB = 20.0 };

        const double d = 3_000.0;
        const double h = 500.0;

        var aDefault = GroundAbsorptionModel.ComputeAttenuationDb(d, h, defaultCfg);
        var aStrong  = GroundAbsorptionModel.ComputeAttenuationDb(d, h, strongCfg);

        aStrong.Should().BeGreaterThan(aDefault,
            because: "larger Amax0 should produce stronger attenuation");
    }
}



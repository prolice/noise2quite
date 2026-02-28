using FluentAssertions;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// Tests for the canonical influence-zone filter logic.
///
/// The private <c>IsAircraftInInfluenceZone</c> method is mirrored here as a
/// pure function so it can be tested independently.  It MUST stay byte-for-byte
/// identical to the implementation in <c>VirtualNoiseComputerService</c>.
///
/// Whenever you change the production constants / formula, update both.
/// </summary>
public class InfluenceZoneTests
{
    // ── Mirror of the production constants / function ────────────────────────
    // Keep in sync with VirtualNoiseComputerService.IsAircraftInInfluenceZone.

    private const double MaxAltKm        = 15.0;
    private const double GroundMinFactor = 0.10;
    private const double GroundMinAbsKm  = 0.2;
    private const double GroundMinCapKm  = 1.0;

    private static bool IsAircraftInInfluenceZone(double horizKm, double altM, double influenceRadiusKm)
    {
        if (horizKm > influenceRadiusKm + 1.0) return false;

        var groundMin    = Math.Clamp(influenceRadiusKm * GroundMinFactor, GroundMinAbsKm, GroundMinCapKm);
        groundMin        = Math.Min(groundMin, influenceRadiusKm);

        var altKm        = Math.Clamp(altM / 1000.0, 0.0, MaxAltKm);
        var t            = altKm / MaxAltKm;
        var coneRadiusKm = groundMin + (influenceRadiusKm - groundMin) * t;

        return horizKm <= coneRadiusKm;
    }

    // ── Tests ────────────────────────────────────────────────────────────────

    [Fact]
    public void Aircraft_WellOutsidePerimeter_IsRejected()
    {
        // 3 km influence radius, aircraft 5 km away (> 3+1 = 4 km hard limit)
        IsAircraftInInfluenceZone(horizKm: 5.0, altM: 5000, influenceRadiusKm: 3.0)
            .Should().BeFalse();
    }

    [Fact]
    public void Aircraft_HighAlt_InsideFullRadius_IsAccepted()
    {
        // At 15 000 m (max) the cone equals the full influence radius (3 km)
        // Aircraft 2.9 km away should be accepted.
        IsAircraftInInfluenceZone(horizKm: 2.9, altM: 15_000, influenceRadiusKm: 3.0)
            .Should().BeTrue();
    }

    [Fact]
    public void Aircraft_GroundLevel_OutsideGroundMin_IsRejected()
    {
        // At alt = 0 m the cone radius = groundMin = max(3*0.10, 0.2) = max(0.3, 0.2) = 0.3 km
        // Aircraft 0.5 km away should be rejected.
        IsAircraftInInfluenceZone(horizKm: 0.5, altM: 0, influenceRadiusKm: 3.0)
            .Should().BeFalse();
    }

    [Fact]
    public void Aircraft_GroundLevel_InsideGroundMin_IsAccepted()
    {
        // At alt = 0 m the cone radius = 0.3 km; aircraft at 0.2 km should pass.
        IsAircraftInInfluenceZone(horizKm: 0.2, altM: 0, influenceRadiusKm: 3.0)
            .Should().BeTrue();
    }

    [Fact]
    public void PreFilter_PlusOneMargin_AllowsSlightOvershoot()
    {
        // Aircraft at horizKm = 3.8 km (> radius 3.0, but ≤ 4.0 = 3+1) should not be
        // fast-rejected by the +1 km margin.  At high alt (7500 m → t=0.5) the cone
        // reaches 0.3 + (3-0.3)*0.5 = 1.65 km — still not enough, so it IS rejected by
        // the cone gate (not the pre-filter).
        IsAircraftInInfluenceZone(horizKm: 3.8, altM: 7_500, influenceRadiusKm: 3.0)
            .Should().BeFalse("cone radius at 7.5 km alt = 1.65 km < 3.8 km");
    }

    [Fact]
    public void Aircraft_AtExactConeRadius_IsAccepted()
    {
        // At altitude 7500 m (t=0.5), radius for 3km VNP = 0.3 + (3-0.3)*0.5 = 1.65 km.
        // Aircraft exactly at 1.65 km should be accepted (boundary inclusive).
        IsAircraftInInfluenceZone(horizKm: 1.65, altM: 7_500, influenceRadiusKm: 3.0)
            .Should().BeTrue();
    }

    [Fact]
    public void GroundMinIsCappedAt1Km_ForLargeInfluenceRadius()
    {
        // Influence radius = 20 km; ground min = max(20*0.10, 0.2) = 2.0, but cap = 1.0 km
        // → actual ground min = 1.0 km.
        // Aircraft at 0.9 km, alt = 0 → should pass (0.9 ≤ 1.0).
        IsAircraftInInfluenceZone(horizKm: 0.9, altM: 0, influenceRadiusKm: 20.0)
            .Should().BeTrue();

        // Aircraft at 1.1 km, alt = 0 → should fail (1.1 > 1.0).
        IsAircraftInInfluenceZone(horizKm: 1.1, altM: 0, influenceRadiusKm: 20.0)
            .Should().BeFalse();
    }

    [Fact]
    public void SmallVnp_GroundMinIsAbsoluteFloor()
    {
        // Influence radius = 0.5 km; groundMinFactor * 0.5 = 0.05 < 0.2 (floor) → groundMin = 0.2
        // but also capped at min(0.2, 0.5) = 0.2.
        // Aircraft at 0.18 km, alt = 0 → should pass.
        IsAircraftInInfluenceZone(horizKm: 0.18, altM: 0, influenceRadiusKm: 0.5)
            .Should().BeTrue();

        // Aircraft at 0.22 km, alt = 0 → should fail (0.22 > 0.2).
        IsAircraftInInfluenceZone(horizKm: 0.22, altM: 0, influenceRadiusKm: 0.5)
            .Should().BeFalse();
    }

    [Theory]
    [InlineData(0,       3.0,   0.30)]   // ground level: groundMin = 0.3 km
    [InlineData(7_500,   3.0,   1.65)]   // half altitude: midpoint interpolation
    [InlineData(15_000,  3.0,   3.00)]   // ceiling: full radius
    [InlineData(0,       1.0,   0.20)]   // small VNP: groundMin = abs floor 0.2
    [InlineData(15_000,  1.0,   1.00)]   // small VNP: full radius at ceiling
    public void ConeRadius_MatchesExpected(double altM, double radiusKm, double expectedConeKm)
    {
        // Aircraft exactly at expectedConeKm should be accepted.
        IsAircraftInInfluenceZone(horizKm: expectedConeKm - 0.001, altM: altM, influenceRadiusKm: radiusKm)
            .Should().BeTrue($"just inside cone at alt={altM}m, radius={radiusKm}km");

        // Aircraft just beyond should be rejected.
        IsAircraftInInfluenceZone(horizKm: expectedConeKm + 0.001, altM: altM, influenceRadiusKm: radiusKm)
            .Should().BeFalse($"just outside cone at alt={altM}m, radius={radiusKm}km");
    }
}


using FluentAssertions;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// Tests for the canonical influence-zone filter logic.
///
/// The private <c>IsAircraftInInfluenceZone</c> method is mirrored here as a
/// pure function so it can be tested independently.  It MUST stay byte-for-byte
/// identical to the implementation in <c>VirtualNoiseComputerService</c>.
///
/// Filter rule (slant-distance):
///   1. Fast pre-reject:  horizKm > influenceRadiusKm + 1.0  → false
///   2. Altitude cap:     altM    > MaxAltKm * 1000          → false
///   3. Slant gate:       sqrt(horizKm² + altKm²) ≤ influenceRadiusKm
/// </summary>
public class InfluenceZoneTests
{
    // ── Mirror of the production constants / function ────────────────────────
    // Keep in sync with VirtualNoiseComputerService.IsAircraftInInfluenceZone.

    private const double MaxAltKm = 15.0;

    private static bool IsAircraftInInfluenceZone(double horizKm, double altM, double influenceRadiusKm)
    {
        if (horizKm > influenceRadiusKm + 1.0) return false;
        if (altM    > MaxAltKm * 1000.0)       return false;

        var altKm   = altM / 1000.0;
        var slantKm = Math.Sqrt(horizKm * horizKm + altKm * altKm);
        return slantKm <= influenceRadiusKm;
    }

    // ── Pre-filter (fast reject) ─────────────────────────────────────────────

    [Fact]
    public void Aircraft_WellOutsidePerimeter_IsRejected()
    {
        // horizKm 5.0 > radius 3.0 + 1.0 = 4.0 → fast reject
        IsAircraftInInfluenceZone(horizKm: 5.0, altM: 5_000, influenceRadiusKm: 3.0)
            .Should().BeFalse();
    }

    [Fact]
    public void PreFilter_PlusOneMargin_DoesNotFastReject()
    {
        // horizKm 3.5 ≤ 3.0 + 1.0 = 4.0 → survives pre-filter, then slant check
        // slant = sqrt(3.5² + 1²) ≈ 3.64 km > 3.0 → still rejected by slant gate
        IsAircraftInInfluenceZone(horizKm: 3.5, altM: 1_000, influenceRadiusKm: 3.0)
            .Should().BeFalse("slant distance exceeds radius even though horiz is within margin");
    }

    // ── Altitude cap ─────────────────────────────────────────────────────────

    [Fact]
    public void Aircraft_AboveAltCap_IsRejected()
    {
        // 16 000 m > 15 000 m cap
        IsAircraftInInfluenceZone(horizKm: 0.1, altM: 16_000, influenceRadiusKm: 20.0)
            .Should().BeFalse();
    }

    [Fact]
    public void Aircraft_ExactlyAtAltCap_IsNotRejectedByCapAlone()
    {
        // 15 000 m is the cap boundary — alt check uses strict >, so 15 000 passes
        // slant = sqrt(0² + 15²) = 15 km ≤ 20 km → accepted
        IsAircraftInInfluenceZone(horizKm: 0.0, altM: 15_000, influenceRadiusKm: 20.0)
            .Should().BeTrue();
    }

    // ── Slant-distance gate ───────────────────────────────────────────────────

    [Fact]
    public void Aircraft_LowAlt_CloseHoriz_IsAccepted()
    {
        // The bug scenario from the user report:
        // alt = 195 m, horiz = 3.43 km, radius = 5 km
        // slant = sqrt(3.43² + 0.195²) ≈ 3.435 km ≤ 5.0 → accepted
        IsAircraftInInfluenceZone(horizKm: 3.43, altM: 195, influenceRadiusKm: 5.0)
            .Should().BeTrue("low-altitude close aircraft must be included");
    }

    [Fact]
    public void Aircraft_LowAlt_BeyondRadius_IsRejected()
    {
        // alt = 100 m, horiz = 5.1 km, radius = 5 km
        // slant = sqrt(5.1² + 0.1²) ≈ 5.101 km > 5.0 → rejected
        IsAircraftInInfluenceZone(horizKm: 5.1, altM: 100, influenceRadiusKm: 5.0)
            .Should().BeFalse();
    }

    [Fact]
    public void Aircraft_HighAlt_SlantExceedsRadius_IsRejected()
    {
        // alt = 10 000 m = 10 km, horiz = 3 km, radius = 5 km
        // slant = sqrt(3² + 10²) ≈ 10.44 km > 5.0 → rejected (high-altitude transit)
        IsAircraftInInfluenceZone(horizKm: 3.0, altM: 10_000, influenceRadiusKm: 5.0)
            .Should().BeFalse("high-altitude transit must be excluded");
    }

    [Fact]
    public void Aircraft_AtExactSlantRadius_IsAccepted()
    {
        // radius = 5 km, alt = 3 km, need horizKm so sqrt(h²+9) = 5 → h = 4 km
        IsAircraftInInfluenceZone(horizKm: 4.0, altM: 3_000, influenceRadiusKm: 5.0)
            .Should().BeTrue("exact slant boundary is inclusive");
    }

    [Fact]
    public void Aircraft_JustBeyondSlantRadius_IsRejected()
    {
        // Same geometry, just 0.01 km further
        IsAircraftInInfluenceZone(horizKm: 4.01, altM: 3_000, influenceRadiusKm: 5.0)
            .Should().BeFalse();
    }

    [Fact]
    public void Aircraft_PurelyVertical_SlantEqualsAlt()
    {
        // Directly overhead: horizKm = 0, slant = alt
        // alt = 4 km, radius = 5 km → slant 4 ≤ 5 → accepted
        IsAircraftInInfluenceZone(horizKm: 0.0, altM: 4_000, influenceRadiusKm: 5.0)
            .Should().BeTrue();

        // alt = 6 km, radius = 5 km → slant 6 > 5 → rejected
        IsAircraftInInfluenceZone(horizKm: 0.0, altM: 6_000, influenceRadiusKm: 5.0)
            .Should().BeFalse();
    }

    // ── Theory: slant = sqrt(h² + a²) vs radius ──────────────────────────────

    [Theory]
    [InlineData(3.43,  195,    5.0,  true)]    // user's RYR8527 case — must pass
    [InlineData(0.0,   0,      3.0,  true)]    // on ground directly below — pass
    [InlineData(3.0,   0,      3.0,  true)]    // exactly at horiz radius, alt=0 — pass
    [InlineData(3.001, 0,      3.0,  false)]   // 1 m beyond horiz radius — fail
    [InlineData(2.0,   2_000,  3.0,  true)]    // sqrt(4+4) ≈ 2.83 ≤ 3 — pass
    [InlineData(2.5,   2_000,  3.0,  false)]   // sqrt(6.25+4) ≈ 3.20 > 3 — fail
    [InlineData(0.5,   14_999, 5.0,  false)]   // slant≈15 km >> 5 km radius — fail
    public void SlantFilter_Theory(double horizKm, double altM, double radiusKm, bool expected)
    {
        IsAircraftInInfluenceZone(horizKm, altM, radiusKm)
            .Should().Be(expected,
                $"horizKm={horizKm}, altM={altM}, radiusKm={radiusKm}");
    }
}


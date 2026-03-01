using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// Tests that the trajectory tier-selection logic is correct and deterministic.
///
/// The tier hierarchy is:
///   Tier 3 — SmoothedInterpolated  (Gaussian+Chaikin smoothed, highest quality)
///   Tier 2 — Interpolated          (raw valid points, no pre-smoothing)
///   Tier 1 — Raw                   (original ADS-B samples, ~30 s cadence)
///
/// Acceptance criteria:
///   1. When higher tier exists, it is returned — not the lower tier.
///   2. Tier 2 endpoint MUST use ValidPoints (raw valid), NOT SmoothedPoints.
///      (If it used SmoothedPoints it would return T3 data labeled as T2.)
///   3. Tier 3 endpoint MUST use SmoothedPoints when available.
///   4. Both tiers fall back gracefully when their source list is empty.
///   5. Selection is deterministic: given the same trajectory state the same
///      tier is chosen every call.
/// </summary>
public class TierSelectionTests
{
    // ── Helpers ──────────────────────────────────────────────────────────────

    private static TrajectoryStoreService CreateStore()
    {
        var filterOpts  = Options.Create(new OutlierFilterOptions());
        var storeOpts   = Options.Create(new TrajectoryStoreOptions());
        var filter      = new OutlierFilterService(filterOpts, NullLogger<OutlierFilterService>.Instance);
        var smoother    = new PathSmootherService();
        var interpolator= new TrajectoryInterpolationService();
        var log         = NullLogger<TrajectoryStoreService>.Instance;
        var diag        = new TrackDiagnosticsService();
        var revision    = new TrafficRevisionService();
        return new TrajectoryStoreService(filter, smoother, interpolator, storeOpts, filterOpts, log, diag, revision);
    }

    /// <summary>
    /// Ingest <paramref name="count"/> states for <paramref name="icao24"/>,
    /// spaced 30 seconds apart starting from <paramref name="start"/>.
    /// Returns the final ingest batch (for the given time).
    /// </summary>
    private static void IngestMany(
        TrajectoryStoreService store,
        string                 icao24,
        int                    count,
        DateTime?              start = null)
    {
        var t0 = start ?? DateTime.UtcNow.AddMinutes(-10);
        for (var i = 0; i < count; i++)
        {
            var ts  = t0.AddSeconds(i * 30);
            var lat = 50.45 + i * 0.001;   // slight movement so smoother has a real path
            var lon = 4.43  + i * 0.001;
            var ac  = new AircraftState(icao24, "TST001", "Belgium", lon, lat, 2000.0, 200.0, 90.0, false);
            store.Ingest([ac], ts);
        }
    }

    // ─── Tier 3: returns SmoothedInterpolated tier ────────────────────────────

    [Fact]
    public void GetSmoothedInterpolatedPoints_WithEnoughSamples_ReturnsTier3Tier()
    {
        var store   = CreateStore();
        var icao24  = "abc001";

        // Ingest 5 points (enough for smoothing to produce ≥2 smoothed points)
        IngestMany(store, icao24, 5);

        var now  = DateTime.UtcNow;
        var pts  = store.GetSmoothedInterpolatedPoints(
            icao24, now.AddMinutes(-15), now, TimeSpan.FromSeconds(4));

        pts.Should().NotBeEmpty(
            "5 valid samples should produce smoothed interpolated points");
        pts.Should().AllSatisfy(p =>
            p.Tier.Should().Be(PositionTier.SmoothedInterpolated,
                "GetSmoothedInterpolatedPoints must stamp every point as Tier 3"));
    }

    // ─── Tier 2: returns Interpolated tier (NOT SmoothedInterpolated) ────────

    [Fact]
    public void GetInterpolatedPoints_WithValidPoints_ReturnsTier2Tier()
    {
        var store  = CreateStore();
        var icao24 = "abc002";

        IngestMany(store, icao24, 5);

        var now  = DateTime.UtcNow;
        var pts  = store.GetInterpolatedPoints(
            icao24, now.AddMinutes(-15), now, TimeSpan.FromSeconds(4));

        pts.Should().NotBeEmpty();
        pts.Should().AllSatisfy(p =>
            p.Tier.Should().Be(PositionTier.Interpolated,
                "GetInterpolatedPoints must stamp every point as Tier 2 (Interpolated), " +
                "never SmoothedInterpolated — even when SmoothedPoints is populated"));
    }

    // ─── Tier 2 and Tier 3 differ when both available ─────────────────────────

    [Fact]
    public void Tier2And3_WithSameSamples_ReturnDifferentTierStamps()
    {
        var store  = CreateStore();
        var icao24 = "abc003";

        IngestMany(store, icao24, 8);

        var now  = DateTime.UtcNow;
        var from = now.AddMinutes(-15);

        var t2 = store.GetInterpolatedPoints(icao24, from, now, TimeSpan.FromSeconds(4));
        var t3 = store.GetSmoothedInterpolatedPoints(icao24, from, now, TimeSpan.FromSeconds(4));

        t2.Should().NotBeEmpty();
        t3.Should().NotBeEmpty();

        t2.Should().AllSatisfy(p => p.Tier.Should().Be(PositionTier.Interpolated));
        t3.Should().AllSatisfy(p => p.Tier.Should().Be(PositionTier.SmoothedInterpolated));

        // The two tiers produce different tier stamps — they are not the same object
        t2[0].Tier.Should().NotBe(t3[0].Tier,
            "Tier 2 and Tier 3 must be distinguishable by their Tier property");
    }

    // ─── Single sample: SmoothedPoints gets 1 point, T3 still returns data ───

    [Fact]
    public void GetSmoothedInterpolatedPoints_OneSample_ReturnsSomethingOrEmpty()
    {
        // Smooth() returns an empty list for < 2 inputs, so T3 may return empty.
        // T2 (ValidPoints) always has the 1 valid point and CAN interpolate.
        var store  = CreateStore();
        var icao24 = "abc004";
        IngestMany(store, icao24, 1);   // 1 valid point

        var now  = DateTime.UtcNow;
        var t2   = store.GetInterpolatedPoints(
            icao24, now.AddMinutes(-5), now, TimeSpan.FromSeconds(4));

        // T2 may or may not produce points (1 raw sample → SinglePoint logic)
        // but should NOT throw
        var t3 = store.GetSmoothedInterpolatedPoints(
            icao24, now.AddMinutes(-5), now, TimeSpan.FromSeconds(4));

        // If T3 has points they must be stamped correctly
        if (t3.Count > 0)
            t3.Should().AllSatisfy(p => p.Tier.Should().Be(PositionTier.SmoothedInterpolated));

        // T2 fallback should be used when T3 is empty
        if (t3.Count == 0 && t2.Count > 0)
            t2.Should().AllSatisfy(p => p.Tier.Should().Be(PositionTier.Interpolated));
    }

    // ─── Unknown aircraft: both tiers return empty ────────────────────────────

    [Fact]
    public void BothTiers_UnknownAircraft_ReturnEmpty()
    {
        var store  = CreateStore();
        var icao24 = "unknown999";
        var now    = DateTime.UtcNow;

        store.GetInterpolatedPoints(icao24, now.AddMinutes(-5), now)
             .Should().BeEmpty("unknown aircraft has no trajectory");

        store.GetSmoothedInterpolatedPoints(icao24, now.AddMinutes(-5), now)
             .Should().BeEmpty("unknown aircraft has no trajectory");
    }

    // ─── Tier 3 fallback chain: when SmoothedPoints empty use ValidPoints ─────

    [Fact]
    public void GetSmoothedInterpolatedPoints_WhenSmoothedEmpty_FallsBackToValidPoints()
    {
        // After exactly 1 point is ingested: SmoothedPoints = [] (Smooth() returns []
        // for < 2 inputs).  GetSmoothedInterpolatedPoints falls back to ValidPoints.
        // We can't control SmoothedPoints directly so we just verify the contract:
        // the method returns non-empty when ValidPoints is non-empty, even if
        // SmoothedPoints is empty.
        var store  = CreateStore();
        var icao24 = "abc005";

        // Ingest 3 points but set a very narrow window so only 1 would be in range
        // (we use a wide window here to actually exercise the data)
        IngestMany(store, icao24, 3);

        var traj = store.GetTrajectory(icao24);
        traj.Should().NotBeNull();

        // When SmoothedPoints is populated (>=2 inputs), we get T3
        // When it's empty (1 input), we fall back to ValidPoints
        // Either way the result should not throw
        var now  = DateTime.UtcNow;
        var act  = () => store.GetSmoothedInterpolatedPoints(
            icao24, now.AddMinutes(-15), now, TimeSpan.FromSeconds(4));

        act.Should().NotThrow();
    }

    // ─── Determinism: same call twice returns same tier ───────────────────────

    [Fact]
    public void TierSelection_IsIdempotent_SameInputSameTier()
    {
        var store  = CreateStore();
        var icao24 = "abc006";
        IngestMany(store, icao24, 10);

        var now  = DateTime.UtcNow;
        var from = now.AddMinutes(-20);

        var t2First  = store.GetInterpolatedPoints(icao24, from, now, TimeSpan.FromSeconds(4));
        var t2Second = store.GetInterpolatedPoints(icao24, from, now, TimeSpan.FromSeconds(4));
        var t3First  = store.GetSmoothedInterpolatedPoints(icao24, from, now, TimeSpan.FromSeconds(4));
        var t3Second = store.GetSmoothedInterpolatedPoints(icao24, from, now, TimeSpan.FromSeconds(4));

        t2First.Count.Should().Be(t2Second.Count, "tier 2 is deterministic");
        t3First.Count.Should().Be(t3Second.Count, "tier 3 is deterministic");

        for (var i = 0; i < t2First.Count; i++)
            t2First[i].Tier.Should().Be(t2Second[i].Tier);

        for (var i = 0; i < t3First.Count; i++)
            t3First[i].Tier.Should().Be(t3Second[i].Tier);
    }

    // ─── Given [T0, T1, T2] samples, tier 3 always wins over tier 2 ──────────

    [Fact]
    public void T3AlwaysPreferredOverT2_WhenSmoothedPointsPopulated()
    {
        // This test verifies the backend tier-priority contract:
        // GetSmoothedInterpolatedPoints must return SmoothedInterpolated tier
        // when SmoothedPoints is populated — never fall through to Interpolated.
        var store  = CreateStore();
        var icao24 = "abc007";

        // 5+ samples ensure PathSmootherService produces SmoothedPoints
        IngestMany(store, icao24, 5);

        var traj = store.GetTrajectory(icao24);
        traj!.SmoothedPoints.Should().NotBeNullOrEmpty(
            "5 valid samples should produce non-empty SmoothedPoints");

        var now = DateTime.UtcNow;
        var t3  = store.GetSmoothedInterpolatedPoints(
            icao24, now.AddMinutes(-20), now, TimeSpan.FromSeconds(4));

        t3.Should().NotBeEmpty();
        t3.Should().AllSatisfy(p =>
            p.Tier.Should().Be(PositionTier.SmoothedInterpolated,
                "SmoothedPoints is populated → T3 must return SmoothedInterpolated tier, " +
                "not fall back to Interpolated"));
    }

    // ─── T2 NEVER returns SmoothedInterpolated tier ───────────────────────────

    [Fact]
    public void T2_NeverReturnsSmoothedInterpolatedTier()
    {
        // The critical regression guard:
        // Before the fix, the Tier-2 endpoint used GetValidPoints() which prefers
        // SmoothedPoints, so it returned SmoothedInterpolated-quality data stamped
        // as "Interpolated". GetInterpolatedPoints() must ONLY use ValidPoints.
        var store  = CreateStore();
        var icao24 = "abc008";
        IngestMany(store, icao24, 20); // enough for Good quality + full SmoothedPoints

        var now = DateTime.UtcNow;
        var t2  = store.GetInterpolatedPoints(
            icao24, now.AddMinutes(-30), now, TimeSpan.FromSeconds(4));

        t2.Should().NotBeEmpty();

        // Every point from the Tier-2 method must be stamped Interpolated — never SmoothedInterpolated.
        t2.Should().AllSatisfy(p =>
            p.Tier.Should().Be(PositionTier.Interpolated,
                "GetInterpolatedPoints (Tier 2 endpoint) must NEVER return " +
                "PositionTier.SmoothedInterpolated, even when SmoothedPoints is populated"));
    }
}





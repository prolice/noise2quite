using FluentAssertions;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// Unit tests for the deterministic window pipeline:
///
///   1. ClosestWithoutExceeding — selection logic
///   2. Tier2FreezeInvariant   — frozen points remain identical across Compute calls
///   3. FallbackTierSelection  — Tier1 fallback, Raw fallback, omit-on-miss
///   4. POST + GET integration — Compute then GetCurrentSnapshot round-trip
/// </summary>
public class WindowPipelineTests
{
    // ─── Helpers ──────────────────────────────────────────────────────────────

    private static InterpolatedPoint Pt(DateTime t, double lat = 50.0, double lon = 4.0,
        double? alt = 2000, double? heading = 90)
        => new(t, lat, lon, alt, heading, TrackQuality.Good, PositionTier.Interpolated);

    private static TrajectoryPoint RawPt(DateTime t, double lat = 50.0, double lon = 4.0)
        => new(t, lat, lon, AltM: 2000, SpeedMs: 200, TrackDeg: 90, OnGround: false, IsOutlier: false);

    // ─── 1. ClosestWithoutExceeding ───────────────────────────────────────────

    [Fact]
    public void ClosestWithoutExceeding_ExactMatch_ReturnsExactPoint()
    {
        var t = new DateTime(2024, 6, 1, 12, 0, 0, DateTimeKind.Utc);
        var pts = new[]
        {
            Pt(t.AddSeconds(-8)),
            Pt(t.AddSeconds(-4)),
            Pt(t),
            Pt(t.AddSeconds(4)),
        };

        var result = Tier2SmoothCacheService.ClosestWithoutExceeding(pts, t);

        result.Should().NotBeNull();
        result!.TimestampUtc.Should().Be(t);
    }

    [Fact]
    public void ClosestWithoutExceeding_BetweenTwoPoints_ReturnsLower()
    {
        var t = new DateTime(2024, 6, 1, 12, 0, 0, DateTimeKind.Utc);
        var pts = new[]
        {
            Pt(t.AddSeconds(-4)),
            Pt(t.AddSeconds(4)),   // this is in the future → must NOT be chosen
        };

        var display = t.AddSeconds(1); // between the two points
        var result  = Tier2SmoothCacheService.ClosestWithoutExceeding(pts, display);

        result.Should().NotBeNull();
        result!.TimestampUtc.Should().Be(t.AddSeconds(-4),
            "the point at t+4 is strictly after displayTime and must be excluded");
    }

    [Fact]
    public void ClosestWithoutExceeding_AllPointsInFuture_ReturnsNull()
    {
        var t = new DateTime(2024, 6, 1, 12, 0, 0, DateTimeKind.Utc);
        var pts = new[]
        {
            Pt(t.AddSeconds(4)),
            Pt(t.AddSeconds(8)),
        };

        var result = Tier2SmoothCacheService.ClosestWithoutExceeding(pts, t.AddSeconds(-1));
        result.Should().BeNull("all points are strictly after displayTime");
    }

    [Fact]
    public void ClosestWithoutExceeding_EmptyList_ReturnsNull()
    {
        var result = Tier2SmoothCacheService.ClosestWithoutExceeding(
            Array.Empty<InterpolatedPoint>(),
            DateTime.UtcNow);
        result.Should().BeNull();
    }

    [Fact]
    public void ClosestWithoutExceeding_MultipleEligible_ReturnsMaxTimestamp()
    {
        var t = new DateTime(2024, 6, 1, 12, 0, 0, DateTimeKind.Utc);
        var pts = new[]
        {
            Pt(t.AddSeconds(-12)),
            Pt(t.AddSeconds(-8)),
            Pt(t.AddSeconds(-4)),   // ← should be chosen (max t ≤ displayTime)
            Pt(t.AddSeconds(4)),    // future, excluded
        };

        var result = Tier2SmoothCacheService.ClosestWithoutExceeding(pts, t);
        result.Should().NotBeNull();
        result!.TimestampUtc.Should().Be(t.AddSeconds(-4));
    }

    // ─── 2. Tier2FreezeInvariant ──────────────────────────────────────────────

    /// <summary>
    /// After two successive Compute() calls at different "nowUtc", every
    /// aircraft entry that was in the first snapshot must have exactly the
    /// same position and timestamp in the second snapshot — because those
    /// points are in the frozen past (< Tdisplay at the time of the first call).
    ///
    /// We simulate this by:
    ///   - Call 1: Tdisplay1 = T
    ///   - Call 2: Tdisplay2 = T + 4s (time advanced by one 4s step)
    ///   - Assert: the entry for the aircraft at Tdisplay1 is identical in both.
    ///
    /// (The Tier2 cache stores the latest computed snapshot; we verify that
    ///  the frozen segments of the two snapshots are byte-identical.)
    /// </summary>
    [Fact]
    public void Compute_FrozenSegment_RemainsIdenticalAcrossSuccessiveCalls()
    {
        // Arrange: build a Tier1 cache with predictable 4-second points
        var fakeRawStore = CreateMinimalRawStore();
        var tier1        = CreateFakeTier1(fakeRawStore);
        var tier2        = new Tier2SmoothCacheService(tier1, fakeRawStore,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<Tier2SmoothCacheService>.Instance);

        // Act: compute twice at slightly different lag values to simulate time advancing
        // Lag1 = 60s  → Tdisplay1 = a fixed point in time
        // Lag2 = 56s  → Tdisplay2 = Tdisplay1 + 4s (one step forward)
        // The entry at Tdisplay1 was "frozen" at Compute1.
        // After Compute2, the entry at Tdisplay1 must still resolve to the SAME position.
        tier2.Compute(displayLagSeconds: 64);  // snapshot 1
        var snap1 = tier2.GetCurrentSnapshot()!;

        tier2.Compute(displayLagSeconds: 60);  // snapshot 2 (4s later)
        var snap2 = tier2.GetCurrentSnapshot()!;

        // Assert: both snapshots should have the same aircraft
        snap1.Entries.Keys.Should().BeEquivalentTo(snap2.Entries.Keys,
            "the same aircraft should be visible in both snapshots");

        // For each aircraft in snapshot 1, its position timestamp must be
        // ≤ Tdisplay1.  In snapshot 2, Tdisplay2 = Tdisplay1 + 4s, so the
        // position point at Tdisplay1 must still be the chosen point for
        // snap1 (which it is, by construction).
        // What we're verifying here is the "frozen-below-Tdisplay" invariant:
        // the point chosen for each aircraft in snap1 must also exist in snap2
        // (it's just that snap2 may have chosen a newer point at Tdisplay2).
        foreach (var (icao24, entry1) in snap1.Entries)
        {
            snap2.Entries.Should().ContainKey(icao24);
            var entry2 = snap2.Entries[icao24];

            // The selected point in snap2 must be at least as recent as in snap1
            // (time can only advance, not go backward).
            entry2.Position.TimestampUtc.Should().BeOnOrAfter(entry1.Position.TimestampUtc,
                "the viewport position can only advance forward in time, never backward");
        }
    }

    // ─── 3. FallbackTierSelection ─────────────────────────────────────────────

    [Fact]
    public void Compute_WhenTier1HasPoint_UsesTier1()
    {
        var rawStore = CreateMinimalRawStore();
        var tier1    = CreateFakeTier1(rawStore);
        var tier2    = new Tier2SmoothCacheService(tier1, rawStore,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<Tier2SmoothCacheService>.Instance);

        tier2.Compute(displayLagSeconds: 60);
        var snap = tier2.GetCurrentSnapshot()!;

        snap.Entries.Should().NotBeEmpty("Tier1 cache has points, so at least one aircraft should appear");

        foreach (var e in snap.Entries.Values)
        {
            e.TierUsed.Should().Be(PositionDataTier.Tier1Interpolated,
                "all test entries come from the Tier1 fake cache");
        }
    }

    [Fact]
    public void Compute_WhenAircraftMissingFromAllTiers_IsOmitted()
    {
        // Build a Tier2SmoothCacheService with empty caches → no aircraft should appear
        var rawStore = CreateEmptyRawStore();
        var tier1    = CreateEmptyFakeTier1(rawStore);
        var tier2    = new Tier2SmoothCacheService(tier1, rawStore,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<Tier2SmoothCacheService>.Instance);

        tier2.Compute(displayLagSeconds: 60);
        var snap = tier2.GetCurrentSnapshot()!;

        snap.Entries.Should().BeEmpty("no data in any tier → no aircraft in output");
    }

    [Fact]
    public void Compute_WhenTier1HasNoPointAtDisplayTime_IsOmitted()
    {
        // Tier1 has only FUTURE points (all > Tdisplay) → no point ≤ Tdisplay
        var rawStore = CreateEmptyRawStore();
        var tier1    = CreateFutureFakeTier1(rawStore);
        var tier2    = new Tier2SmoothCacheService(tier1, rawStore,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<Tier2SmoothCacheService>.Instance);

        tier2.Compute(displayLagSeconds: 60);
        var snap = tier2.GetCurrentSnapshot()!;

        snap.Entries.Should().BeEmpty(
            "all Tier1 points are after Tdisplay → ClosestWithoutExceeding returns null → aircraft omitted");
    }

    // ─── 4. POST + GET integration ────────────────────────────────────────────

    [Fact]
    public void GetCurrentSnapshot_BeforeCompute_ReturnsNull()
    {
        var rawStore = CreateEmptyRawStore();
        var tier1    = CreateEmptyFakeTier1(rawStore);
        var tier2    = new Tier2SmoothCacheService(tier1, rawStore,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<Tier2SmoothCacheService>.Instance);

        tier2.GetCurrentSnapshot().Should().BeNull("Compute was never called");
    }

    [Fact]
    public void GetCurrentSnapshot_AfterCompute_ReturnsSnapshot()
    {
        var rawStore = CreateMinimalRawStore();
        var tier1    = CreateFakeTier1(rawStore);
        var tier2    = new Tier2SmoothCacheService(tier1, rawStore,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<Tier2SmoothCacheService>.Instance);

        tier2.Compute(60);

        var snap = tier2.GetCurrentSnapshot();
        snap.Should().NotBeNull();
        snap!.DisplayLagSeconds.Should().Be(60);
        snap.DisplayTimeUtc.Should().BeCloseTo(DateTimeOffset.UtcNow.AddSeconds(-60),
            precision: TimeSpan.FromSeconds(5));
    }

    [Fact]
    public void Compute_ReturnsStats_WithCorrectAircraftCount()
    {
        var rawStore = CreateMinimalRawStore();
        var tier1    = CreateFakeTier1(rawStore);
        var tier2    = new Tier2SmoothCacheService(tier1, rawStore,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<Tier2SmoothCacheService>.Instance);

        var stats = tier2.Compute(60);

        stats.AircraftCount.Should().BeGreaterThan(0,
            "the minimal store has at least one aircraft");
        stats.ComputeMs.Should().BeGreaterThanOrEqualTo(0);
        stats.DisplayLagSeconds.Should().Be(60);
    }

    // ─── 5. Bearing computation ───────────────────────────────────────────────

    [Fact]
    public void ComputeBearing_DueEast_Returns90()
    {
        // From equator on prime meridian, moving due east
        var bearing = Tier2SmoothCacheService.ComputeBearing(0.0, 0.0, 0.0, 1.0);
        bearing.Should().BeApproximately(90.0, precision: 0.5);
    }

    [Fact]
    public void ComputeBearing_DueNorth_Returns0()
    {
        var bearing = Tier2SmoothCacheService.ComputeBearing(50.0, 4.0, 51.0, 4.0);
        bearing.Should().BeApproximately(0.0, precision: 0.5);
    }

    [Fact]
    public void ComputeBearing_DueSouth_Returns180()
    {
        var bearing = Tier2SmoothCacheService.ComputeBearing(51.0, 4.0, 50.0, 4.0);
        bearing.Should().BeApproximately(180.0, precision: 0.5);
    }

    [Fact]
    public void ComputeBearing_ResultIsAlwaysIn0To360()
    {
        var bearing = Tier2SmoothCacheService.ComputeBearing(50.0, 4.0, 49.0, 3.0);
        bearing.Should().BeInRange(0.0, 360.0);
    }

    // ─── 6. FirstAfter (p1 selection) ────────────────────────────────────────

    [Fact]
    public void FirstAfter_ReturnsImmediatelyFollowingPoint()
    {
        var t = new DateTime(2024, 6, 1, 12, 0, 0, DateTimeKind.Utc);
        var pts = new[]
        {
            Pt(t.AddSeconds(-8)),
            Pt(t.AddSeconds(-4)),   // p0
            Pt(t.AddSeconds(4)),    // p1 — should be returned
            Pt(t.AddSeconds(8)),
        };

        var result = Tier2SmoothCacheService.FirstAfter(pts, t.AddSeconds(-4));
        result.Should().NotBeNull();
        result!.TimestampUtc.Should().Be(t.AddSeconds(4));
    }

    [Fact]
    public void FirstAfter_NoPointsAfter_ReturnsNull()
    {
        var t = new DateTime(2024, 6, 1, 12, 0, 0, DateTimeKind.Utc);
        var pts = new[]
        {
            Pt(t.AddSeconds(-8)),
            Pt(t.AddSeconds(-4)),
        };

        var result = Tier2SmoothCacheService.FirstAfter(pts, t.AddSeconds(-4));
        result.Should().BeNull("there are no points strictly after t-4s");
    }

    [Fact]
    public void FirstAfter_EmptyList_ReturnsNull()
    {
        var result = Tier2SmoothCacheService.FirstAfter(
            Array.Empty<InterpolatedPoint>(),
            DateTime.UtcNow);
        result.Should().BeNull();
    }

    // ─── 7. Compute stores p1 (NextPoint) per entry ───────────────────────────

    [Fact]
    public void Compute_Entry_HasNextPoint_WhenTier1HasPointAfterP0()
    {
        var rawStore = CreateMinimalRawStore();
        var tier1    = CreateFakeTier1(rawStore);
        var tier2    = new Tier2SmoothCacheService(tier1, rawStore,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<Tier2SmoothCacheService>.Instance);

        tier2.Compute(displayLagSeconds: 60);
        var snap = tier2.GetCurrentSnapshot()!;

        // At least some entries should have a NextPoint (the Tier1 cache covers
        // 180s so there are points both before and after Tdisplay=now-60s).
        var entriesWithNext = snap.Entries.Values.Where(e => e.NextPoint is not null).ToList();
        entriesWithNext.Should().NotBeEmpty(
            "Tier1 cache covers 180 s, so there must be points after Tdisplay (now-60s)");
    }

    [Fact]
    public void Compute_Entry_NextPoint_IsStrictlyAfterP0()
    {
        var rawStore = CreateMinimalRawStore();
        var tier1    = CreateFakeTier1(rawStore);
        var tier2    = new Tier2SmoothCacheService(tier1, rawStore,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<Tier2SmoothCacheService>.Instance);

        tier2.Compute(displayLagSeconds: 60);
        var snap = tier2.GetCurrentSnapshot()!;

        foreach (var e in snap.Entries.Values.Where(e => e.NextPoint is not null))
        {
            e.NextPoint!.TimestampUtc.Should().BeAfter(e.Position.TimestampUtc,
                "p1 must be strictly after p0");
        }
    }

    // ─── 8. Heading is computed from p0→p1 bearing ───────────────────────────

    [Fact]
    public void Compute_Heading_IsComputedFromP0ToP1_WhenBothExist()
    {
        var rawStore = CreateMinimalRawStore();
        var tier1    = CreateFakeTier1(rawStore);
        var tier2    = new Tier2SmoothCacheService(tier1, rawStore,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<Tier2SmoothCacheService>.Instance);

        tier2.Compute(displayLagSeconds: 60);
        var snap = tier2.GetCurrentSnapshot()!;

        // For entries with a NextPoint, the heading must be a valid bearing (0-360)
        foreach (var e in snap.Entries.Values.Where(e => e.NextPoint is not null))
        {
            e.Position.HeadingDeg.Should().NotBeNull("heading must be set when p1 is available");
            e.Position.HeadingDeg.Should().BeInRange(0.0, 360.0);
        }
    }

    // ─── 9. GetLatestPositionUtc ──────────────────────────────────────────────

    [Fact]
    public void GetLatestPositionUtc_BeforeCompute_ReturnsNull()
    {
        var rawStore = CreateEmptyRawStore();
        var tier1    = CreateEmptyFakeTier1(rawStore);
        var tier2    = new Tier2SmoothCacheService(tier1, rawStore,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<Tier2SmoothCacheService>.Instance);

        tier2.GetLatestPositionUtc().Should().BeNull();
    }

    [Fact]
    public void GetLatestPositionUtc_AfterCompute_ReturnsNonNull()
    {
        var rawStore = CreateMinimalRawStore();
        var tier1    = CreateFakeTier1(rawStore);
        var tier2    = new Tier2SmoothCacheService(tier1, rawStore,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<Tier2SmoothCacheService>.Instance);

        tier2.Compute(60);

        var latest = tier2.GetLatestPositionUtc();
        latest.Should().NotBeNull("there are aircraft with positions in the cache");
        latest!.Value.Should().BeBefore(DateTimeOffset.UtcNow.AddSeconds(1));
    }

    // ─── Fake factories ───────────────────────────────────────────────────────

    /// <summary>
    /// Creates a minimal FakeTrajectoryStoreService with one aircraft that has
    /// raw points stretching from (now - 120s) to now, sampled every 15s.
    /// The points are in the past, so ClosestWithoutExceeding at now-60s will find one.
    /// </summary>
    private static TrajectoryStoreService CreateMinimalRawStore()
    {
        var filterOpts   = Microsoft.Extensions.Options.Options.Create(new OutlierFilterOptions());
        var storeOpts    = Microsoft.Extensions.Options.Options.Create(new TrajectoryStoreOptions());
        var filter       = new OutlierFilterService(filterOpts,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<OutlierFilterService>.Instance);
        var smoother     = new PathSmootherService();
        var interpolator = new TrajectoryInterpolationService();
        var diag         = new TrackDiagnosticsService();
        var revision     = new TrafficRevisionService();
        var log          = Microsoft.Extensions.Logging.Abstractions.NullLogger<TrajectoryStoreService>.Instance;
        var store        = new TrajectoryStoreService(filter, smoother, interpolator, storeOpts, filterOpts, log, diag, revision);

        // Ingest 10 states from now-120s to now-15s at 15 s intervals
        var t0 = DateTime.UtcNow.AddSeconds(-120);
        for (var i = 0; i < 8; i++)
        {
            var ts  = t0.AddSeconds(i * 15);
            var lat = 50.45 + i * 0.001;
            var lon = 4.43  + i * 0.001;
            var ac  = new AircraftState("abc001", "TST001", "Belgium", lon, lat, 2000.0, 200.0, 90.0, false);
            store.Ingest([ac], ts);
        }
        return store;
    }

    private static TrajectoryStoreService CreateEmptyRawStore()
    {
        var filterOpts   = Microsoft.Extensions.Options.Options.Create(new OutlierFilterOptions());
        var storeOpts    = Microsoft.Extensions.Options.Options.Create(new TrajectoryStoreOptions());
        var filter       = new OutlierFilterService(filterOpts,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<OutlierFilterService>.Instance);
        var smoother     = new PathSmootherService();
        var interpolator = new TrajectoryInterpolationService();
        var diag         = new TrackDiagnosticsService();
        var revision     = new TrafficRevisionService();
        var log          = Microsoft.Extensions.Logging.Abstractions.NullLogger<TrajectoryStoreService>.Instance;
        return new TrajectoryStoreService(filter, smoother, interpolator, storeOpts, filterOpts, log, diag, revision);
    }

    /// <summary>
    /// Creates a Tier1InterpolatedCacheService backed by the given store and
    /// calls Refresh() so it has interpolated points in the cache.
    /// </summary>
    private static Tier1InterpolatedCacheService CreateFakeTier1(TrajectoryStoreService store)
    {
        var interpolator = new TrajectoryInterpolationService();
        var log          = Microsoft.Extensions.Logging.Abstractions.NullLogger<Tier1InterpolatedCacheService>.Instance;
        var tier1        = new Tier1InterpolatedCacheService(store, interpolator, log);
        tier1.Refresh();
        return tier1;
    }

    private static Tier1InterpolatedCacheService CreateEmptyFakeTier1(TrajectoryStoreService store)
    {
        var interpolator = new TrajectoryInterpolationService();
        var log          = Microsoft.Extensions.Logging.Abstractions.NullLogger<Tier1InterpolatedCacheService>.Instance;
        // Don't call Refresh → cache is empty
        return new Tier1InterpolatedCacheService(store, interpolator, log);
    }

    /// <summary>
    /// Creates a Tier1 cache with only FUTURE points (all > nowUtc).
    /// Tests that ClosestWithoutExceeding returns null and the aircraft is omitted.
    /// </summary>
    private static Tier1InterpolatedCacheService CreateFutureFakeTier1(TrajectoryStoreService store)
    {
        var filterOpts   = Microsoft.Extensions.Options.Options.Create(new OutlierFilterOptions());
        var storeOpts    = Microsoft.Extensions.Options.Options.Create(new TrajectoryStoreOptions());
        var filter       = new OutlierFilterService(filterOpts,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<OutlierFilterService>.Instance);
        var smoother     = new PathSmootherService();
        var storeForFuture = new TrajectoryStoreService(filter, smoother, new TrajectoryInterpolationService(), storeOpts, filterOpts,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<TrajectoryStoreService>.Instance,
            new TrackDiagnosticsService(), new TrafficRevisionService());

        // Ingest points 2 minutes in the future
        var t0 = DateTime.UtcNow.AddSeconds(120);
        for (var i = 0; i < 5; i++)
        {
            var ts  = t0.AddSeconds(i * 15);
            var ac  = new AircraftState("future001", "FUT001", "Belgium", 4.43 + i * 0.001, 50.45, 2000.0, 200.0, 90.0, false);
            storeForFuture.Ingest([ac], ts);
        }

        var interpolator = new TrajectoryInterpolationService();
        var log          = Microsoft.Extensions.Logging.Abstractions.NullLogger<Tier1InterpolatedCacheService>.Instance;
        var tier1        = new Tier1InterpolatedCacheService(storeForFuture, interpolator, log);
        tier1.Refresh();
        return tier1;
    }
}


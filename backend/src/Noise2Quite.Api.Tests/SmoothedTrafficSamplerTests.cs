using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

// ─────────────────────────────────────────────────────────────────────────────
// SmoothedTrafficSamplerService — unit tests
//
// Coverage:
//   1. InterpolateAt: given smoothed points, snapshot returns the correct
//      interpolated position at time T (verified mathematically).
//   2. Delayed snapshot time: snapshotTime = UtcNow - delaySeconds.
//   3. Stale aircraft omitted: no-track and last-point-too-old aircraft are
//      excluded from the response.
//   4. Trail: when includeTrail=true the returned items carry non-empty Trail
//      arrays that span up to DefaultTrailDuration.
//   5. Before-range clamping: position at a time slightly before the first
//      smoothed point is clamped to that first point.
//   6. After-range clamping: position at a time slightly after the last
//      smoothed point (within staleness tolerance) is clamped to that last point.
//   7. Heading wrap-around: 359° → 1° short-path interpolation.
//   8. Non-delayed snapshot: IsDelayed=false, DelaySeconds=0 in each item.
//   9. Delayed snapshot: IsDelayed=true, DelaySeconds≈configured value.
// ─────────────────────────────────────────────────────────────────────────────

public class SmoothedTrafficSamplerTests
{
    // ─── Helpers ──────────────────────────────────────────────────────────────

    private static TrajectoryPoint Pt(
        DateTime t, double lat, double lon,
        double? alt = 5000, double? speed = 250, double? track = 90)
        => new(t, lat, lon, alt, speed, track, OnGround: false, IsOutlier: false);

    private static SmoothedTrafficSamplerService CreateSampler(
        IReadOnlyDictionary<string, AircraftTrajectory> tracks,
        IEnumerable<string>? rawPresence = null)
    {
        var fakeStore    = new FakeTrajectoryStore(tracks);
        var fakePresence = new FakeRawPresenceService(rawPresence);
        var fakeRevision = new TrafficRevisionService();
        return new SmoothedTrafficSamplerService(
            fakeStore,
            (IRawPresenceService)fakePresence,
            fakeRevision,
            NullLogger<SmoothedTrafficSamplerService>.Instance);
    }

    private static AircraftTrajectory MakeTrajectory(
        string icao24, DateTime firstSeen,
        List<TrajectoryPoint>? smoothed = null,
        List<TrajectoryPoint>? valid    = null)
    {
        var traj = new AircraftTrajectory(icao24, firstSeen)
        {
            SmoothedPoints = smoothed,
            ValidPoints    = valid,
        };
        return traj;
    }

    // ─── 1. InterpolateAt — midpoint interpolation ────────────────────────────

    [Fact]
    public void InterpolateAt_MidpointBetweenTwoPoints_InterpolatesCorrectly()
    {
        var t0 = new DateTime(2024, 1, 1, 12, 0, 0, DateTimeKind.Utc);
        var t1 = t0.AddSeconds(30);
        var pts = new List<TrajectoryPoint>
        {
            Pt(t0, lat: 51.0, lon: 4.0,  alt: 4000, speed: 200, track:  90),
            Pt(t1, lat: 51.3, lon: 4.6,  alt: 6000, speed: 300, track: 120),
        };

        var mid = t0.AddSeconds(15);   // halfway
        var result = SmoothedTrafficSamplerService.InterpolateAt(pts, mid);

        result.Should().NotBeNull();
        result!.Lat.Should().BeApproximately(51.15, precision: 0.001);
        result.Lon.Should().BeApproximately(4.3,   precision: 0.001);
        result.AltM.Should().BeApproximately(5000,  precision: 1.0);
        result.SpeedMs.Should().BeApproximately(250, precision: 1.0);
    }

    // ─── 2. InterpolateAt — exact-match at first / last point ────────────────

    [Fact]
    public void InterpolateAt_ExactFirstPoint_ReturnsFirstPoint()
    {
        var t0 = new DateTime(2024, 1, 1, 12, 0, 0, DateTimeKind.Utc);
        var pts = new List<TrajectoryPoint>
        {
            Pt(t0,               51.0, 4.0),
            Pt(t0.AddSeconds(4), 51.01, 4.01),
        };

        var result = SmoothedTrafficSamplerService.InterpolateAt(pts, t0);

        result.Should().NotBeNull();
        result!.Lat.Should().BeApproximately(51.0, 0.0001);
        result.Lon.Should().BeApproximately(4.0,  0.0001);
    }

    [Fact]
    public void InterpolateAt_ExactLastPoint_ReturnsLastPoint()
    {
        var t0 = new DateTime(2024, 1, 1, 12, 0, 0, DateTimeKind.Utc);
        var t1 = t0.AddSeconds(4);
        var pts = new List<TrajectoryPoint>
        {
            Pt(t0, 51.0, 4.0),
            Pt(t1, 51.01, 4.01),
        };

        var result = SmoothedTrafficSamplerService.InterpolateAt(pts, t1);

        result.Should().NotBeNull();
        result!.Lat.Should().BeApproximately(51.01, 0.0001);
        result.Lon.Should().BeApproximately(4.01,   0.0001);
    }

    // ─── 3. InterpolateAt — empty list returns null ───────────────────────────

    [Fact]
    public void InterpolateAt_EmptyList_ReturnsNull()
    {
        var result = SmoothedTrafficSamplerService.InterpolateAt(
            [], new DateTime(2024, 1, 1, 12, 0, 0, DateTimeKind.Utc));
        result.Should().BeNull();
    }

    // ─── 4. InterpolateAt — before range: clamp within staleness ─────────────

    [Fact]
    public void InterpolateAt_BeforeRange_WithinStaleness_ReturnsFirstPoint()
    {
        var t0 = new DateTime(2024, 1, 1, 12, 0, 0, DateTimeKind.Utc);
        var pts = new List<TrajectoryPoint> { Pt(t0, 51.0, 4.0) };
        var justBefore = t0.AddSeconds(-10);   // 10 s before — within 90 s tolerance

        var result = SmoothedTrafficSamplerService.InterpolateAt(pts, justBefore);

        result.Should().NotBeNull();
        result!.Lat.Should().BeApproximately(51.0, 0.0001);
    }

    // ─── 5. InterpolateAt — before range: too old returns null ───────────────

    [Fact]
    public void InterpolateAt_BeforeRange_TooOld_ReturnsNull()
    {
        var t0 = new DateTime(2024, 1, 1, 12, 0, 0, DateTimeKind.Utc);
        var pts = new List<TrajectoryPoint> { Pt(t0, 51.0, 4.0) };
        var wayBefore = t0.AddSeconds(-200);   // 200 s before — exceeds 90 s tolerance

        var result = SmoothedTrafficSamplerService.InterpolateAt(pts, wayBefore);

        result.Should().BeNull();
    }

    // ─── 6. InterpolateAt — after range: clamp within staleness ──────────────

    [Fact]
    public void InterpolateAt_AfterRange_WithinStaleness_ReturnsLastPoint()
    {
        var t0 = new DateTime(2024, 1, 1, 12, 0, 0, DateTimeKind.Utc);
        var t1 = t0.AddSeconds(30);
        var pts = new List<TrajectoryPoint>
        {
            Pt(t0, 51.0, 4.0),
            Pt(t1, 51.3, 4.6),
        };
        var justAfter = t1.AddSeconds(20);   // 20 s after last — within 90 s tolerance

        var result = SmoothedTrafficSamplerService.InterpolateAt(pts, justAfter);

        result.Should().NotBeNull();
        result!.Lat.Should().BeApproximately(51.3, 0.0001);
    }

    // ─── 7. InterpolateAt — heading wrap-around 359° → 1° ────────────────────

    [Fact]
    public void InterpolateAt_HeadingWrapAround_TakesShortestPath()
    {
        var t0 = new DateTime(2024, 1, 1, 12, 0, 0, DateTimeKind.Utc);
        var t1 = t0.AddSeconds(4);
        var pts = new List<TrajectoryPoint>
        {
            Pt(t0, 51.0, 4.0, track: 359.0),
            Pt(t1, 51.0, 4.0, track:   1.0),
        };

        // At halfway, the heading should wrap to 0° (shortest path 359→1)
        var result = SmoothedTrafficSamplerService.InterpolateAt(pts, t0.AddSeconds(2));

        result.Should().NotBeNull();
        // Shortest path: 359° + 0.5 * (+2°) = 360° ≡ 0°
        result!.HeadingDeg.Should().NotBeNull();
        var h = result.HeadingDeg!.Value % 360.0;
        h.Should().BeApproximately(0.0, precision: 0.1);
    }

    // ─── 8. GetSmoothedSnapshot — stale aircraft omitted ─────────────────────

    [Fact]
    public void GetSmoothedSnapshot_StaleAircraft_OmittedFromResult()
    {
        var now  = DateTime.UtcNow;
        // Create aircraft whose last smoothed point is 200 s in the past
        var tOld = now.AddSeconds(-200);
        var staleTrajectory = MakeTrajectory("abc123", tOld,
            smoothed: [Pt(tOld.AddSeconds(-4), 51.0, 4.0), Pt(tOld, 51.01, 4.01)]);

        var sampler = CreateSampler(
            new Dictionary<string, AircraftTrajectory>
            {
                ["abc123"] = staleTrajectory,
            });

        var result = sampler.GetSmoothedSnapshot(now);

        result.Should().BeEmpty("aircraft with stale smoothed track must be excluded");
    }

    // ─── 9. GetSmoothedSnapshot — fresh aircraft included ────────────────────

    [Fact]
    public void GetSmoothedSnapshot_FreshAircraft_IncludedInResult()
    {
        var now = DateTime.UtcNow;
        var t0  = now.AddSeconds(-30);
        var t1  = now.AddSeconds(-10);

        var freshTrajectory = MakeTrajectory("abc123", t0,
            smoothed: [Pt(t0, 51.0, 4.0), Pt(t1, 51.01, 4.01)]);

        var sampler = CreateSampler(
            new Dictionary<string, AircraftTrajectory>
            {
                ["abc123"] = freshTrajectory,
            });

        var result = sampler.GetSmoothedSnapshot(now);

        result.Should().HaveCount(1);
        result[0].Icao24.Should().Be("ABC123");
        result[0].IsDelayed.Should().BeFalse();
        result[0].DelaySeconds.Should().Be(0);
    }

    // ─── 10. GetSmoothedSnapshot — IsDelayed and DelaySeconds ────────────────

    [Fact]
    public void GetDelayedSmoothedSnapshot_SetsIsDelayedAndDelaySeconds()
    {
        var now       = DateTime.UtcNow;
        var delay     = 60;
        // Points must bracket (now - delay)
        var snapTime  = now.AddSeconds(-delay);
        var t0        = snapTime.AddSeconds(-20);
        var t1        = snapTime.AddSeconds( 20);

        var traj = MakeTrajectory("def456", t0,
            smoothed: [Pt(t0, 51.0, 4.0), Pt(t1, 51.02, 4.02)]);

        var sampler = CreateSampler(
            new Dictionary<string, AircraftTrajectory>
            {
                ["def456"] = traj,
            });

        var result = sampler.GetDelayedSmoothedSnapshot(delaySeconds: delay);

        result.Should().HaveCount(1);
        var item = result[0];
        item.IsDelayed.Should().BeTrue();
        item.DelaySeconds.Should().BeGreaterThanOrEqualTo(delay - 2)
                                   .And.BeLessThanOrEqualTo(delay + 2);
    }

    // ─── 11. GetSmoothedSnapshot — no smoothed points, valid fallback ─────────

    [Fact]
    public void GetSmoothedSnapshot_NoSmoothedPoints_FallsBackToValidPoints()
    {
        var now = DateTime.UtcNow;
        var t0  = now.AddSeconds(-20);
        var t1  = now.AddSeconds(-5);

        // SmoothedPoints is null; ValidPoints has data
        var traj = MakeTrajectory("ghi789", t0,
            smoothed: null,
            valid:    [Pt(t0, 51.5, 4.5), Pt(t1, 51.51, 4.51)]);

        var sampler = CreateSampler(
            new Dictionary<string, AircraftTrajectory>
            {
                ["ghi789"] = traj,
            });

        var result = sampler.GetSmoothedSnapshot(now);

        // Should still appear — valid fallback is acceptable
        result.Should().HaveCount(1);
        result[0].Icao24.Should().Be("GHI789");
    }

    // ─── 12. GetSmoothedSnapshot — no data at all → omitted ──────────────────

    [Fact]
    public void GetSmoothedSnapshot_NoDataAtAll_OmitsAircraft()
    {
        var now  = DateTime.UtcNow;
        var traj = MakeTrajectory("jkl000", now,
            smoothed: null,
            valid:    null);

        var sampler = CreateSampler(
            new Dictionary<string, AircraftTrajectory>
            {
                ["jkl000"] = traj,
            });

        var result = sampler.GetSmoothedSnapshot(now);
        result.Should().BeEmpty();
    }

    // ─── 13. GetSmoothedSnapshot with trail ───────────────────────────────────

    [Fact]
    public void GetSmoothedSnapshot_WithTrail_TrailContainsPointsInWindow()
    {
        var now   = DateTime.UtcNow;
        var start = now.AddMinutes(-5);

        // Build 75 points (5 minutes × 60 s / 4 s per point)
        var pts = Enumerable.Range(0, 75)
            .Select(i => Pt(start.AddSeconds(i * 4), 51.0 + i * 0.0001, 4.0 + i * 0.0001))
            .ToList();

        var traj = MakeTrajectory("trail01", start, smoothed: pts);

        var sampler = CreateSampler(
            new Dictionary<string, AircraftTrajectory>
            {
                ["trail01"] = traj,
            });

        var result = sampler.GetSmoothedSnapshot(now, includeTrail: true);

        result.Should().HaveCount(1);
        var trail = result[0].Trail;
        trail.Should().NotBeNull();
        trail!.Length.Should().BeGreaterThan(0, "trail must contain points within the default window");
        // All trail points must be within [now - DefaultTrailDuration, now]
        var windowStart = now - SmoothedTrafficSamplerService.DefaultTrailDuration;
        trail.All(p => p.T.UtcDateTime >= windowStart && p.T.UtcDateTime <= now)
             .Should().BeTrue("trail points must be within the trailing window");
    }

    // ─── 14. GetPositionAt — returns correct position ────────────────────────

    [Fact]
    public void GetPositionAt_MidpointBetweenTwoPoints_ReturnsInterpolatedPosition()
    {
        var now = DateTime.UtcNow;
        var t0  = now.AddSeconds(-10);
        var t1  = now.AddSeconds( 10);

        var traj = MakeTrajectory("abc123", t0,
            smoothed: [Pt(t0, 51.0, 4.0), Pt(t1, 51.2, 4.2)]);

        var sampler = CreateSampler(
            new Dictionary<string, AircraftTrajectory>
            {
                ["abc123"] = traj,
            });

        var result = sampler.GetPositionAt("abc123", now);

        result.Should().NotBeNull();
        result!.Lat.Should().BeApproximately(51.1, 0.001);
        result.Lon.Should().BeApproximately(4.1,  0.001);
        result.IsStale.Should().BeFalse();
    }

    // ─── 15. GetPositionAt — unknown icao24 returns null ─────────────────────

    [Fact]
    public void GetPositionAt_UnknownIcao_ReturnsNull()
    {
        var sampler = CreateSampler(new Dictionary<string, AircraftTrajectory>());
        var result  = sampler.GetPositionAt("UNKNOWN", DateTime.UtcNow);
        result.Should().BeNull();
    }

    // ─── 16. GetTrail — returns points within window ──────────────────────────

    [Fact]
    public void GetTrail_ReturnsOnlyPointsWithinWindow()
    {
        var now   = DateTime.UtcNow;
        var start = now.AddMinutes(-10);   // 10 minutes of points

        var pts = Enumerable.Range(0, 150)   // 10 min × 60 s / 4 s
            .Select(i => Pt(start.AddSeconds(i * 4), 51.0 + i * 0.0001, 4.0))
            .ToList();

        var traj = MakeTrajectory("trail99", start, smoothed: pts);

        var sampler = CreateSampler(
            new Dictionary<string, AircraftTrajectory>
            {
                ["trail99"] = traj,
            });

        var trail = sampler.GetTrail("trail99", now, TimeSpan.FromMinutes(3));

        trail.Should().NotBeEmpty();
        var windowStart = now.AddMinutes(-3);
        trail.All(p => p.T.UtcDateTime >= windowStart && p.T.UtcDateTime <= now)
             .Should().BeTrue();
    }

    // ─── 17. InterpolateAt — multi-segment binary search ─────────────────────

    [Fact]
    public void InterpolateAt_MultipleSegments_BinarySearchFindsCorrectBracket()
    {
        var t0  = new DateTime(2024, 1, 1, 12, 0, 0, DateTimeKind.Utc);
        var pts = Enumerable.Range(0, 20)
            .Select(i => Pt(t0.AddSeconds(i * 4), 51.0 + i * 0.01, 4.0))
            .ToList();

        // Query at the 10th interval (40 s into the track)
        var target    = t0.AddSeconds(40);
        var result    = SmoothedTrafficSamplerService.InterpolateAt(pts, target);

        result.Should().NotBeNull();
        // Points at i=10 have lat=51.10; target is exact so it should equal that
        result!.Lat.Should().BeApproximately(51.10, 0.0001);
    }
    // ─── 18. Raw-presence gate: absent ICAO excluded even with valid smoothed track ─

    [Fact]
    public void GetSmoothedSnapshot_IcaoAbsentFromRawPresence_IsExcluded()
    {
        var now = DateTime.UtcNow;
        var t0  = now.AddSeconds(-30);
        var t1  = now.AddSeconds(-5);

        // Aircraft has a perfectly valid smoothed track...
        var traj = MakeTrajectory("abc123", t0,
            smoothed: [Pt(t0, 51.0, 4.0), Pt(t1, 51.01, 4.01)]);

        // ...but is NOT in the raw presence set (landed / left bbox).
        var sampler = CreateSampler(
            new Dictionary<string, AircraftTrajectory>
            {
                ["abc123"] = traj,
            },
            rawPresence: []   // empty presence set → "abc123" is absent
        );

        var result = sampler.GetSmoothedSnapshot(now);

        result.Should().BeEmpty(
            "aircraft absent from raw presence must be excluded even when smoothed track is valid");
    }

    // ─── 19. Raw-presence gate: present ICAO with valid track is included ────────

    [Fact]
    public void GetSmoothedSnapshot_IcaoInRawPresence_IsIncluded()
    {
        var now = DateTime.UtcNow;
        var t0  = now.AddSeconds(-30);
        var t1  = now.AddSeconds(-5);

        var traj = MakeTrajectory("abc123", t0,
            smoothed: [Pt(t0, 51.0, 4.0), Pt(t1, 51.01, 4.01)]);

        // Explicitly list "abc123" as present in the raw feed.
        var sampler = CreateSampler(
            new Dictionary<string, AircraftTrajectory>
            {
                ["abc123"] = traj,
            },
            rawPresence: ["abc123"]
        );

        var result = sampler.GetSmoothedSnapshot(now);

        result.Should().HaveCount(1, "aircraft present in raw feed with valid track must be included");
        result[0].Icao24.Should().Be("ABC123");
    }

    // ─── 20. Raw-presence gate: empty presence set is permissive (warm-up phase) ─

    [Fact]
    public void GetSmoothedSnapshot_EmptyPresenceSet_AllTracksIncluded()
    {
        // When rawPresence is null (not provided), the service is created
        // with a null/empty FakeRawPresenceService that returns Count=0.
        // The sampler must treat Count=0 as "not yet warmed up — pass all through".
        var now = DateTime.UtcNow;
        var t0  = now.AddSeconds(-30);
        var t1  = now.AddSeconds(-5);

        var traj = MakeTrajectory("abc123", t0,
            smoothed: [Pt(t0, 51.0, 4.0), Pt(t1, 51.01, 4.01)]);

        // rawPresence = null → FakeRawPresenceService returns Count=0
        var sampler = CreateSampler(
            new Dictionary<string, AircraftTrajectory>
            {
                ["abc123"] = traj,
            },
            rawPresence: null   // simulate not-yet-warm (first startup)
        );

        var result = sampler.GetSmoothedSnapshot(now);

        result.Should().HaveCount(1,
            "when the presence set is empty (not yet populated) the sampler must not prune");
    }
    // ─── 21. TrackRevision populates correctly in snapshot response ──────────

    [Fact]
    public void GetSmoothedSnapshot_TrackRevision_PopulatesFromRevisionService()
    {
        var now = DateTime.UtcNow;
        var t0  = now.AddSeconds(-30);
        var t1  = now.AddSeconds(-5);

        var traj = MakeTrajectory("abc123", t0,
            smoothed: [Pt(t0, 51.0, 4.0), Pt(t1, 51.01, 4.01)]);

        var fakeStore    = new FakeTrajectoryStore(
            new Dictionary<string, AircraftTrajectory> { ["abc123"] = traj });
        var fakePresence = new FakeRawPresenceService(["abc123"]);
        var revision     = new TrafficRevisionService();
        // Increment twice so revision = 2
        revision.Increment();
        revision.Increment();

        var sampler = new SmoothedTrafficSamplerService(
            fakeStore,
            fakePresence,
            revision,
            NullLogger<SmoothedTrafficSamplerService>.Instance);

        var result = sampler.GetSmoothedSnapshot(now);

        result.Should().HaveCount(1);
        result[0].TrackRevision.Should().Be(2, "revision must reflect the current TrafficRevisionService value");
    }

    // ─── 22. TrackLastPointTimeUtc reflects the newest smoothed point ─────────

    [Fact]
    public void GetSmoothedSnapshot_TrackLastPointTimeUtc_ReflectsNewestPoint()
    {
        var now = DateTime.UtcNow;
        var t0  = now.AddSeconds(-30);
        var t1  = now.AddSeconds(-5);  // newest point

        var traj = MakeTrajectory("abc123", t0,
            smoothed: [Pt(t0, 51.0, 4.0), Pt(t1, 51.01, 4.01)]);

        var sampler = CreateSampler(
            new Dictionary<string, AircraftTrajectory> { ["abc123"] = traj },
            rawPresence: ["abc123"]);

        var result = sampler.GetSmoothedSnapshot(now);

        result.Should().HaveCount(1);
        result[0].TrackLastPointTimeUtc.UtcDateTime
            .Should().BeCloseTo(t1, precision: TimeSpan.FromSeconds(1),
                because: "TrackLastPointTimeUtc must match the newest smoothed track point");
    }

    // ─── 23. TrackPointCount reflects the number of smoothed points ───────────

    [Fact]
    public void GetSmoothedSnapshot_TrackPointCount_ReflectsSmoothedPointCount()
    {
        var now = DateTime.UtcNow;
        var t0  = now.AddSeconds(-40);

        // 5 smoothed points
        var pts = Enumerable.Range(0, 5)
            .Select(i => Pt(t0.AddSeconds(i * 4), 51.0 + i * 0.001, 4.0))
            .ToList();

        var traj = MakeTrajectory("abc123", t0, smoothed: pts);

        var sampler = CreateSampler(
            new Dictionary<string, AircraftTrajectory> { ["abc123"] = traj },
            rawPresence: ["abc123"]);

        var result = sampler.GetSmoothedSnapshot(now);

        result.Should().HaveCount(1);
        result[0].TrackPointCount.Should().Be(5, "TrackPointCount must match the number of smoothed points");
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Fake trajectory store for tests — does not depend on real services
// ─────────────────────────────────────────────────────────────────────────────

/// <summary>
/// Minimal fake that exposes a pre-built dictionary as the active track store.
/// Implements only the ITrajectoryStore interface methods used by the sampler.
/// </summary>
file sealed class FakeTrajectoryStore : ITrajectoryStore
{
    private readonly IReadOnlyDictionary<string, AircraftTrajectory> _tracks;

    public FakeTrajectoryStore(IReadOnlyDictionary<string, AircraftTrajectory> tracks)
    {
        _tracks = tracks;
    }

    public IReadOnlyDictionary<string, AircraftTrajectory> GetAll() => _tracks;

    public AircraftTrajectory? GetTrajectory(string icao24)
        => _tracks.TryGetValue(icao24.Trim().ToLowerInvariant(), out var t) ? t : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Fake raw presence service for tests
// ─────────────────────────────────────────────────────────────────────────────

/// <summary>
/// Minimal fake that exposes a fixed set of ICAOs as the raw-presence snapshot.
/// When constructed with <c>null</c>, it reports Count=0 (warm-up / pass-through).
/// </summary>
file sealed class FakeRawPresenceService : IRawPresenceService
{
    private readonly IReadOnlySet<string> _presence;
    private readonly bool _isWarmedUp;

    /// <param name="icaos">
    ///   Pass <c>null</c> to simulate the not-yet-warm state (first startup).
    ///   Pass an empty array to simulate "warm, but no aircraft present".
    ///   Pass non-empty to simulate a normal warm state with known ICAOs.
    /// </param>
    public FakeRawPresenceService(IEnumerable<string>? icaos)
    {
        if (icaos is null)
        {
            _presence   = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            _isWarmedUp = false;
        }
        else
        {
            _presence = new HashSet<string>(
                icaos.Select(i => i.Trim().ToLowerInvariant()),
                StringComparer.OrdinalIgnoreCase);
            _isWarmedUp = true;  // Treat any explicit list (even empty) as warmed-up
        }
    }

    public bool IsPresent(string icao24) => _presence.Contains(icao24);
    public IReadOnlySet<string> CurrentPresence => _presence;
    public bool IsWarmedUp => _isWarmedUp;
    public string? GetCallsign(string icao24) => null; // not needed for sampler tests
    public string? GetCategory(string icao24) => null;
}

using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>What the application accepts from OpenSky, and when it considers it true.</summary>
public class OpenSkyDataTests
{
    private const double Lat = 50.46, Lon = 4.45;
    private readonly DateTime _now = new(2026, 1, 1, 12, 0, 0, DateTimeKind.Utc);

    private static TrajectoryStoreService Store()
    {
        var filterOpts = Options.Create(new OutlierFilterOptions());
        return new TrajectoryStoreService(
            new OutlierFilterService(filterOpts, NullLogger<OutlierFilterService>.Instance),
            new PathSmootherService(), new TrajectoryInterpolationService(),
            Options.Create(new TrajectoryStoreOptions()), filterOpts,
            NullLogger<TrajectoryStoreService>.Instance, new TrackDiagnosticsService(), new TrafficRevisionService());
    }

    private static AircraftState State(double northKm) =>
        new("abc123", "TST1", null, Lon, Lat + northKm / 111.195, 2000, 220, 0, OnGround: false, VerticalRate: 0);

    // ── Aircraft we no longer hear from ───────────────────────────────────────

    [Theory]
    [InlineData(0,   true)]
    [InlineData(140, false)]   // still in the 180 s window, but too old to show
    [InlineData(600, false)]
    public void AircraftLeavesTheMapWhenItsLastPositionIsTooOld(int lastSeenSecondsAgo, bool shown)
    {
        var store = Store();
        for (var i = 4; i >= 0; i--)
            store.Ingest([State(-6.6 * i)], DateTime.UtcNow.AddSeconds(-lastSeenSecondsAgo - 30 * i));
        var tier1 = new Tier1InterpolatedCacheService(store, new TrajectoryInterpolationService(),
            NullLogger<Tier1InterpolatedCacheService>.Instance);
        tier1.Refresh();
        var tier2 = new Tier2SmoothCacheService(tier1, store, NullLogger<Tier2SmoothCacheService>.Instance);
        tier2.Compute(1);

        (tier2.GetEntry("abc123") is not null).Should().Be(shown);
    }

    // ── Impossible jumps ──────────────────────────────────────────────────────

    [Theory]
    [InlineData(6.6,  false)]   // 220 m/s, a normal cruise
    [InlineData(9,    false)]   // 300 m/s, strong tailwind
    [InlineData(20,   true)]
    [InlineData(49,   true)]    // was accepted
    public void JumpIn30Seconds(double km, bool rejected)
    {
        var store = Store();
        store.Ingest([State(0)],         _now);
        store.Ingest([State(6.6)],       _now.AddSeconds(30));
        store.Ingest([State(6.6 + km)],  _now.AddSeconds(60));
        store.GetTrajectory("abc123")!.Points[^1].IsOutlier.Should().Be(rejected);
    }

    [Fact]
    public void WrongFirstPointDoesNotRejectTheGoodOnes()
    {
        var store = Store();
        store.Ingest([State(300)], _now);
        for (var i = 1; i <= 4; i++) store.Ingest([State(6.6 * i)], _now.AddSeconds(30 * i));
        store.GetTrajectory("abc123")!.Points.Select(p => p.IsOutlier)
            .Should().Equal(true, false, false, false, false);
    }
}

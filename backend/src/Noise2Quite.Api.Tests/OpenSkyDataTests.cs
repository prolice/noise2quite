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

    // ── Time of the position ──────────────────────────────────────────────────

    private static AircraftState Parse(string json) =>
        AircraftState.TryParse(System.Text.Json.JsonSerializer.Deserialize<List<object?>>(json)!)!;

    [Fact]
    public void PositionTimeIsReadFromOpenSky()
    {
        var state = Parse("""["abc123","TST1 ","Belgium",1767268795,1767268799,4.45,50.46,1000,false,75,245,-3.5,null,1080,null,false,0]""");
        state.GeoAltitude.Should().Be(1080);
        state.PositionTimeUtc.Should().Be(new DateTime(2026, 1, 1, 11, 59, 55, DateTimeKind.Utc));
        Parse("""["abc123","TST1","Belgium",null,1767268799,4.45,50.46,1000,false,75,245]""").PositionTimeUtc.Should().BeNull();
    }

    [Fact]
    public void SampleIsDatedFromItsPosition_RepeatedOnesAreIgnored()
    {
        var store = Store();
        store.Ingest([State(0) with { PositionTimeUtc = _now.AddSeconds(-5) }], _now);
        store.Ingest([State(0) with { PositionTimeUtc = _now.AddSeconds(-5) }], _now.AddSeconds(30));
        store.Ingest([State(9) with { PositionTimeUtc = _now.AddSeconds(90) }], _now.AddSeconds(60));   // clock ahead

        store.GetTrajectory("abc123")!.Points.Select(p => p.TimestampUtc)
            .Should().Equal(_now.AddSeconds(-5), _now.AddSeconds(60));
    }

    // ── Altitude ──────────────────────────────────────────────────────────────

    [Fact]
    public void AltitudeIsTheSatelliteOne_AndDoesNotJumpWhenItIsMissing()
    {
        var altitudes = new AltitudeService(null!, null!);
        double? At(int seconds, double? baro, double? geo, double? geoid = 46, string icao = "abc123") =>
            altitudes.ToSeaLevel([State(0) with { Icao24 = icao, BaroAltitude = baro, GeoAltitude = geo }],
                _now.AddSeconds(seconds), geoid, qnh_hPa: 1023.25)[0].BaroAltitude;

        At(0,   1000, 1146).Should().Be(1100);                         // satellite, minus the geoid
        At(30,  1200, null).Should().Be(1300);                         // same gap as before
        At(60,  1000, 9000).Should().Be(1100);                         // absurd satellite altitude
        At(600, 1000, null).Should().BeApproximately(1083.2, 0.01);    // gap too old: QNH
        At(0,   1000, 1146, geoid: null, icao: "def456").Should().BeApproximately(1083.2, 0.01);
        At(0,   null, 1146, icao: "ghi789").Should().Be(1100);
        At(0,   null, null, icao: "jkl012").Should().BeNull();
    }

    // ── OpenSky no longer answers ─────────────────────────────────────────────

    [Theory]
    [InlineData(60,  true)]
    [InlineData(119, true)]    // delay of 60 s, plus two polls of 30 s
    [InlineData(121, false)]
    public void SnapshotExpires(int ageSeconds, bool served)
    {
        var buffer = new TrafficBufferService(
            Options.Create(new TrafficPollerOptions { DelaySeconds = 60, PollIntervalSeconds = 30 }),
            NullLogger<TrafficBufferService>.Instance);
        buffer.Push(new AircraftSnapshot(_now, []));

        (buffer.GetSnapshotForDelayedView(_now.AddSeconds(ageSeconds), TimeSpan.FromSeconds(60)) is not null)
            .Should().Be(served);
    }

    // ── Aircraft we no longer hear from ───────────────────────────────────────

    [Theory]
    [InlineData(0,   true)]
    [InlineData(25,  true)]    // carried on for a while
    [InlineData(60,  false)]   // it stood still in the air for up to 90 s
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

    // ── Size of the live window ───────────────────────────────────────────────

    [Fact]
    public void ParkedAircraftDoesNotPileUpPoints()
    {
        var store = Store();
        for (var i = 0; i < 400; i++)
            store.Ingest([State(0) with { OnGround = true, Velocity = 0 }], _now.AddSeconds(30 * i));
        store.GetTrajectory("abc123")!.Points.Should().HaveCount(121);   // 60 min at 30 s
    }
}

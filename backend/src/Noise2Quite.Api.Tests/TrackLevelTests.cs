using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Common;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// The map, the live noise and the history must read the same track: smoothed by default,
/// then filtered, then raw when the level is lowered.
/// </summary>
public class TrackLevelTests
{
    private const double Lat = 50.46, Lon = 4.45, Speed = 90, TurnRate = 3;
    private const double MetresPerDegLat = 6_371_000.0 * Math.PI / 180.0;
    private static readonly double MetresPerDegLon = MetresPerDegLat * Math.Cos(Lat * Math.PI / 180);
    private static readonly TrajectoryInterpolationService Interpolator = new();

    private readonly DateTime _now = DateTime.UtcNow;

    private static TrajectoryStoreService Store()
    {
        var filterOpts = Options.Create(new OutlierFilterOptions());
        return new TrajectoryStoreService(
            new OutlierFilterService(filterOpts, NullLogger<OutlierFilterService>.Instance),
            new PathSmootherService(), Interpolator, Options.Create(new TrajectoryStoreOptions()), filterOpts,
            NullLogger<TrajectoryStoreService>.Instance, new TrackDiagnosticsService(), new TrafficRevisionService());
    }

    /// <summary>North, a 90° right turn of 30 s starting at 0 s, then east.</summary>
    private static (double North, double East, double Track) Truth(double s)
    {
        var radius = Speed / (TurnRate * Math.PI / 180);
        if (s <= 0)  return (Speed * s, 0, 0);
        if (s >= 30) return (radius, radius + Speed * (s - 30), 90);
        var a = TurnRate * s * Math.PI / 180;
        return (radius * Math.Sin(a), radius * (1 - Math.Cos(a)), TurnRate * s);
    }

    private static AircraftState State(double north, double east, double track, double altitude = 1200) =>
        new("abc123", "TST1", null, Lon + east / MetresPerDegLon, Lat + north / MetresPerDegLat,
            altitude, Speed, track, OnGround: false, VerticalRate: 0);

    /// <summary>Samples every 30 s up to now; the turn starts 100 s ago, between two samples.</summary>
    private TrajectoryStoreService Turning()
    {
        var store = Store();
        for (var ago = 240; ago >= 0; ago -= 30)
        {
            var (n, e, track) = Truth(100 - ago);
            store.Ingest([State(n, e, track)], _now.AddSeconds(-ago));
        }
        return store;
    }

    private static double Metres(double lat, double lon, (double North, double East, double Track) p) =>
        Geo.HaversineM(lat, lon, Lat + p.North / MetresPerDegLat, Lon + p.East / MetresPerDegLon);

    private double WorstError(TrajectoryStoreService store)
    {
        var (points, tier) = store.GetTrajectory("abc123")!.Airborne(store.Level);
        return Enumerable.Range(-60, 150).Max(s =>
        {
            var at = _now.AddSeconds(s - 100);
            var p  = Interpolator.Interpolate(points, at, at, TimeSpan.FromSeconds(1), tier).Single();
            return Metres(p.Lat, p.Lon, Truth(s));
        });
    }

    [Fact]
    public void SmoothingIsTheDefault() => Store().Level.Should().Be(PositionTier.SmoothedInterpolated);

    [Theory]
    [InlineData(PositionTier.SmoothedInterpolated)]
    [InlineData(PositionTier.Interpolated)]
    [InlineData(PositionTier.Raw)]
    public void MapAndNoiseHistoryUseTheSamePosition(PositionTier level)
    {
        var store = Turning();
        store.Level = level;
        var tier1 = new Tier1InterpolatedCacheService(store, Interpolator, NullLogger<Tier1InterpolatedCacheService>.Instance);
        tier1.Refresh();

        var points = tier1.GetPoints("abc123").Where(p => p.TimestampUtc < _now).ToList();
        points.Should().HaveCountGreaterThan(30);
        foreach (var p in points)
        {
            var window = store.GetTrajectory("abc123")!
                .WithGround(level, p.TimestampUtc.AddSeconds(-180), p.TimestampUtc.AddSeconds(180));
            var noise = level == PositionTier.Raw
                ? NoiseTrafficSampler.RawStateAt("abc123", window, p.TimestampUtc)
                : NoiseTrafficSampler.StateAt("abc123", window, p.TimestampUtc, Interpolator, a => a - 187);

            p.Tier.Should().Be(level);
            Geo.HaversineM(p.Lat, p.Lon, noise!.Latitude!.Value, noise.Longitude!.Value).Should().BeLessThan(0.01);
            noise.BaroAltitude.Should().BeApproximately(p.AltM!.Value, 0.01);
        }
    }

    [Fact]
    public void FilteredAndSmoothedCurvesFollowATurn()
    {
        var store    = Turning();
        var smoothed = WorstError(store);
        store.Level  = PositionTier.Interpolated;
        var filtered = WorstError(store);

        filtered.Should().BeLessThan(150);
        smoothed.Should().BeLessThan(150);
    }

    [Fact]
    public void RejectedSampleOnlyComesBackAtTheRawLevel()
    {
        var store = Store();
        for (var i = 0; i < 6; i++)
            store.Ingest([State(i == 3 ? 400_000 : i * 2700, 0, 0)], _now.AddSeconds(30 * (i - 6)));
        var track = store.GetTrajectory("abc123")!;

        track.Airborne(PositionTier.SmoothedInterpolated).Points.Should().HaveCount(5);
        track.Airborne(PositionTier.Interpolated).Points.Should().HaveCount(5);
        track.Airborne(PositionTier.Raw).Points.Should().HaveCount(6);
    }

    [Fact]
    public void MissingSmoothedPointsFallBackToTheFilteredOnes()
    {
        var store = Store();
        store.Ingest([State(0, 0, 0)], _now);
        store.GetTrajectory("abc123")!.Airborne(PositionTier.SmoothedInterpolated)
            .Tier.Should().Be(PositionTier.Interpolated);
    }

    [Fact]
    public void LoweringTheLevelAlsoCapsTheSmoothedTrackEndpoint()
    {
        var store = Turning();
        store.Level = PositionTier.Interpolated;
        store.GetSmoothedInterpolatedPoints("abc123", _now.AddSeconds(-120), _now)
            .Should().OnlyContain(p => p.Tier == PositionTier.Interpolated);
    }

    [Fact]
    public void AnArrivalIsNotSmoothedWithTheNextDeparture()
    {
        var store = Store();
        store.Ingest([State(-2000, 0, 0, 400)], _now.AddMinutes(-30));
        store.Ingest([State(0, 0, 0, 250)], _now.AddMinutes(-29.5));
        store.Ingest([State(3000, 0, 0, 500)], _now.AddSeconds(-30));
        store.Ingest([State(5700, 0, 0, 800)], _now);

        store.GetTrajectory("abc123")!.SmoothedPoints!.Select(p => p.AltM).Should().Equal(400, 250, 500, 800);
    }

    [Theory]
    [InlineData(3)]
    [InlineData(4)]
    [InlineData(7)]
    public void SmoothingLeavesAStraightSteadyFlightUnchanged(int count)
    {
        var points = Enumerable.Range(0, count)
            .Select(i => new TrajectoryPoint(_now.AddSeconds(30 * i), Lat + i * 0.02, Lon, 1000 - 100 * i, Speed, 0, false, false))
            .ToList();
        var smoothed = new PathSmootherService().Smooth(points);

        for (var i = 0; i < count; i++)
        {
            Geo.HaversineM(points[i].Lat, points[i].Lon, smoothed[i].Lat, smoothed[i].Lon).Should().BeLessThan(0.01);
            smoothed[i].AltM.Should().BeApproximately(points[i].AltM!.Value, 0.01);
        }
    }

    [Fact]
    public void UnevenIntervalsDoNotMoveTheAircraftAlongItsTrack()
    {
        int[] seconds = [0, 18, 60, 85, 127, 145, 187];
        var points = seconds.Select(s => new TrajectoryPoint(_now.AddSeconds(s),
            Lat, Lon + 200 * s / MetresPerDegLon, 1000 + 8 * s, 200, 90, false, false, 8)).ToList();
        var smoothed = new PathSmootherService().Smooth(points);

        for (var i = 0; i < points.Count; i++)
        {
            Geo.HaversineM(points[i].Lat, points[i].Lon, smoothed[i].Lat, smoothed[i].Lon).Should().BeLessThan(1);
            smoothed[i].AltM.Should().BeApproximately(points[i].AltM!.Value, 0.01);
        }
    }

    [Fact]
    public void JitterIsReducedInStraightFlight()
    {
        var points = Enumerable.Range(0, 9).Select(i => new TrajectoryPoint(_now.AddSeconds(30 * i),
            Lat + (i % 2 == 0 ? 50 : -50) / MetresPerDegLat, Lon + 6000 * i / MetresPerDegLon,
            1000, 200, 90, false, false, 0)).ToList();
        var middle = new PathSmootherService().Smooth(points)[4];

        Geo.HaversineM(middle.Lat, middle.Lon, Lat, middle.Lon).Should().BeLessThan(5);
    }

    [Fact]
    public void WithoutATrackTheSampleIsKept()
    {
        var points = Enumerable.Range(0, 5).Select(i => new TrajectoryPoint(_now.AddSeconds(30 * i),
            Lat + (i == 2 ? 0.01 : 0), Lon, 1000, Speed, i == 1 ? null : 0, false, false)).ToList();
        new PathSmootherService().Smooth(points).Should().Equal(points);
    }

    [Fact]
    public void SmoothedHeadingCrossesNorth()
    {
        var points = new[] { 359.0, 1.0, 359.0 }
            .Select((h, i) => new TrajectoryPoint(_now.AddSeconds(30 * i), Lat, Lon, 1000, Speed, h, false, false)).ToList();
        var heading = new PathSmootherService().Smooth(points)[1].TrackDeg!.Value;
        Math.Min(heading, 360 - heading).Should().BeLessThan(1);
    }
}

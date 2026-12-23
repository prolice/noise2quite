using System.Diagnostics;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

public class InterpolationRangeTests
{
    private static readonly DateTime Start = new(2026, 12, 23, 10, 0, 0, DateTimeKind.Utc);

    private static readonly TrajectoryPoint[] Track = Enumerable.Range(0, 11)
        .Select(i => new TrajectoryPoint(Start.AddSeconds(30 * i), 50.4 + 0.01 * i, 4.4, 1000, null, null, false, false))
        .ToArray();

    [Theory]
    [InlineData(PositionTier.Raw)]
    [InlineData(PositionTier.Interpolated)]
    public void HugeRange_CostsNoMoreThanTheTrack(PositionTier tier)
    {
        var sw = Stopwatch.StartNew();
        var points = new TrajectoryInterpolationService().Interpolate(
            Track, DateTime.MinValue, DateTime.MaxValue, TimeSpan.FromSeconds(1), tier);

        Assert.InRange(points.Count, 300, 361);
        Assert.True(sw.Elapsed < TimeSpan.FromSeconds(5));
    }

    [Fact]
    public void WideRange_KeepsTheGridAndThePointsOfTheCaller()
    {
        var service = new TrajectoryInterpolationService();
        var step    = TimeSpan.FromSeconds(4);
        var from    = Start.AddHours(-3).AddSeconds(1);

        var wide = service.Interpolate(Track, from, Start.AddHours(3), step);

        Assert.All(wide, p => Assert.Equal(0, (p.TimestampUtc - from).Ticks % step.Ticks));
        Assert.Equal(service.Interpolate(Track, wide[0].TimestampUtc, wide[^1].TimestampUtc, step), wide);
        Assert.True(wide[0].TimestampUtc - Start < step);
    }

    [Fact]
    public void RangeOutsideTheTrack_IsEmpty()
    {
        var service = new TrajectoryInterpolationService();
        Assert.Empty(service.Interpolate(Track, Start.AddHours(1), DateTime.MaxValue));
        Assert.Empty(service.Interpolate(Track, DateTime.MinValue, Start.AddHours(-1)));
        Assert.Empty(service.Interpolate(Track, Start, Start.AddMinutes(1), TimeSpan.Zero));
    }
}

using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Tests;

public class NoiseStatisticsTests
{
    private static readonly DateTime T0 = new(2026, 1, 1, 12, 0, 0, DateTimeKind.Utc);

    private static NoiseObservation At(double second, double level) =>
        new(T0.AddSeconds(second), level, level > 0 ? 1 : 0, []);

    [Fact]
    public void Leq_IsAnEnergyMean()
    {
        // 70 dB for one tenth of the time and silence otherwise: 70 - 10 dB. The mean of the decibels is 7.
        var stats = NoiseStatistics.From(Enumerable.Range(0, 600).Select(s => At(s, s < 60 ? 70 : 0)));
        Assert.Equal(60, stats.Leq_dB!.Value, 6);
        Assert.Equal(70, stats.Lmax_dB);
        Assert.Equal(1, stats.EventCount);
        Assert.Equal(10, stats.RecordedMinutes, 6);
    }

    [Fact]
    public void Leq_DoesNotDependOnHowManyTimesASecondIsRecorded()
    {
        var once  = Enumerable.Range(0, 600).Select(s => At(s, s < 60 ? 70 : 40)).ToList();
        var twice = once.Concat(once.Where(o => o.LpTotal_dB > 60).Select(o => o with { CapturedAtUtc = o.CapturedAtUtc.AddSeconds(0.4) }));
        Assert.Equal(NoiseStatistics.From(once).Leq_dB!.Value, NoiseStatistics.From(twice).Leq_dB!.Value, 0.05);
    }

    [Fact]
    public void Gap_IsNotSilence()
    {
        // One minute at 60 dB, an hour without data, one minute at 60 dB.
        var stats = NoiseStatistics.From(Enumerable.Range(0, 60).Concat(Enumerable.Range(3660, 60)).Select(s => At(s, 60)));
        Assert.Equal(60, stats.Leq_dB!.Value, 6);
        Assert.Equal(2, stats.EventCount);
        Assert.Equal(2, stats.RecordedMinutes, 6);
    }

    [Fact]
    public void ShortSilence_DoesNotSplitAnEvent()
        => Assert.Equal(1, NoiseStatistics.From(Enumerable.Range(0, 60).Select(s => At(s, s is > 20 and < 40 ? 0 : 55))).EventCount);

    [Fact]
    public void NoAircraft_HasNoLevel()
    {
        Assert.Equal(new NoiseStatistics(null, null, 0, 0), NoiseStatistics.From([]));
        Assert.Null(NoiseStatistics.From([At(0, 0), At(1, 0)]).Leq_dB);
    }
}

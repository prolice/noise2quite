using Microsoft.Extensions.Logging.Abstractions;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

public class NoiseHistoryTests
{
    private static readonly DateTime T0 = new(2026, 1, 1, 12, 0, 0, DateTimeKind.Utc);
    private readonly NoiseHistoryService _history = new(NullLogger<NoiseHistoryService>.Instance);

    private NoiseHistoryTests Record(IEnumerable<int> seconds, Func<int, double> level)
    {
        foreach (var s in seconds)
        {
            var dB = level(s);
            _history.PushFrame(new NoiseFrame
            {
                CapturedAtUtc = T0.AddSeconds(s),
                Items         = [new("P", dB, dB > 0 ? 1 : 0, T0.AddSeconds(s), dB > 0)],
            });
        }
        return this;
    }

    private (IReadOnlyList<NoiseHistoryStep> Steps, NoiseStatistics Statistics) Read(int resolution = 60, int from = 0, int to = 7200)
        => _history.GetHistory("p", T0.AddSeconds(from), T0.AddSeconds(to), resolution);

    [Fact]
    public void Leq_IsAnEnergyMean()
    {
        // 70 dB for one tenth of the time and silence otherwise: 70 - 10 dB. The mean of the decibels is 7.
        var stats = Record(Enumerable.Range(0, 600), s => s < 60 ? 70 : 0).Read().Statistics;
        Assert.Equal(new NoiseStatistics(60, 70, 1, 10), stats);
    }

    [Fact]
    public void Gap_IsNotSilence()
    {
        // One minute at 60 dB, an hour without data, one minute at 60 dB.
        var (steps, stats) = Record(Enumerable.Range(0, 60).Concat(Enumerable.Range(3660, 60)), _ => 60).Read();
        Assert.Equal(new NoiseStatistics(60, 60, 2, 2), stats);
        Assert.Equal([T0, T0.AddSeconds(3660)], steps.Select(s => s.CapturedAtUtc));
    }

    [Theory]
    [InlineData(30, 1)]
    [InlineData(31, 2)]
    public void EventsAreSeparatedByMoreThan30SecondsOfSilence(int silence, int events)
    {
        // Neither edge falls on a slot boundary.
        var stats = Record(Enumerable.Range(0, 120), s => s <= 17 || s >= 17 + silence ? 55 : 0).Read().Statistics;
        Assert.Equal(events, stats.EventCount);
    }

    [Fact]
    public void NoAircraft_HasNoLevel()
    {
        Assert.Equal(new NoiseStatistics(null, null, 0, 0), Read().Statistics);
        Assert.Equal(new NoiseHistoryStep(T0, null, null, 0, 2), Record([0, 1], _ => 0).Read().Steps.Single());
    }

    [Fact]
    public void PeriodAndStepAreThoseAsked()
    {
        Record(Enumerable.Range(0, 3600), s => s / 60 + 1);   // 1 dB more each minute
        var (steps, stats) = Read(resolution: 300, from: 600, to: 1199);
        Assert.Equal([15.0, 20.0], steps.Select(s => s.Lmax_dB!.Value));
        Assert.All(steps, s => Assert.Equal(300, s.Seconds));
        Assert.Equal(20, stats.Lmax_dB);
        Assert.Equal(10, stats.RecordedMinutes);
    }

    [Fact]
    public void OnlyTheLast24HoursAreKept()
    {
        Record([0, 1], _ => 90);
        Record(Enumerable.Range(86_400, 60), _ => 50);
        Assert.Equal(60, _history.GetCount("P"));
        Assert.Equal(50, Read(to: 90_000).Statistics.Lmax_dB);
    }
}

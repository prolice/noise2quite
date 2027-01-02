using FluentAssertions;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>One night at a station, from two saved days.</summary>
public class NoiseEventsTests
{
    private static readonly ActiveAirport Airport = new() { Icao = "EBCI", Timezone = "Europe/Brussels" };
    private static readonly DateOnly Evening = new(2026, 12, 30);
    private static readonly long From = TrackHistoryService.NightOf(Airport, Evening).FromUtc, To = From + 8 * 3600, Midnight = From + 3600;

    private static NoisePass Pass(long start, int seconds, double lmax, string icao = "4ca24e", int? loudestAfter = null)
        => new(icao, null, Time(start), Time(start + (loudestAfter ?? seconds / 2)), lmax, lmax + 10, 1000, seconds);
    private static DateTime Time(long utc) => DateTimeOffset.FromUnixTimeSeconds(utc).UtcDateTime;

    private static StationNoise Part(long from, long to, NoisePass[] passes, HistoryGap[]? gaps = null, NoiseRun[]? runs = null)
        => new("P", "P", from, to, runs ?? [], gaps ?? [], NoiseIndicatorService.Compute("P", Airport, []) with { Passes = passes });

    private static NightNoise Night(NoisePass[] before, NoisePass[] after, HistoryGap[]? gaps = null, NoiseRun[]? runs = null, double passLevel = 45)
        => NoiseEvents.Night(Evening, From, To, [Part(Midnight - 86400, Midnight, before), Part(Midnight, Midnight + 86400, after, gaps, runs)], passLevel);

    [Theory]
    [InlineData(2026, 12, 30, 8)]
    [InlineData(2027, 3, 27, 7)]
    [InlineData(2026, 10, 24, 9)]
    public void TheNight_FollowsTheClocks(int y, int m, int d, int hours)
    {
        var (from, to) = TrackHistoryService.NightOf(Airport, new DateOnly(y, m, d));
        (to - from).Should().Be(hours * 3600);
    }

    [Fact]
    public void AnAircraftHeardAtMidnight_IsOnePass_WithItsWholeEnergy()
    {
        var night = Night([Pass(Midnight - 40, 40, 66)], [Pass(Midnight, 20, 62), Pass(Midnight + 600, 20, 61)]);
        night.Passes.Should().HaveCount(2, "the second flight of this aircraft is another pass");
        night.Passes[0].DurationSeconds.Should().Be(60);
        night.Passes[0].Lmax_dB.Should().Be(66);
        night.Passes[0].Sel_dB.Should().BeApproximately(10 * Math.Log10(Math.Pow(10, 7.6) + Math.Pow(10, 7.2)), 0.06);
        night.Above.Select(a => a.Passes).Should().Equal(2, 1, 0);
    }

    [Fact]
    public void TheLongestCalm_StopsAtAnAircraft_AndAtMissingData()
    {
        var night = Night([], [Pass(Midnight + 3600, 60, 60)], [new HistoryGap(Midnight + 3 * 3600, Midnight + 4 * 3600)]);
        night.Calm.Should().Be(new NoiseCalm(Midnight + 4 * 3600, To), "from 04:00 to 07:00, and not across the hour that is not known");
        night.Recorded.Should().Be(0.875);
        night.QuietHours.Should().Be(6, "the hour of the aircraft and the one without data are left out");
    }

    [Fact]
    public void WithoutAircraft_TheWholeNightIsCalm_ButNotWithoutData()
    {
        var night = Night([], []);
        (night.Calm, night.QuietHours, night.Leq_dB, night.Recorded).Should().Be((new NoiseCalm(From, To), 8, null, 1.0));
        var unknown = NoiseEvents.Night(Evening, From, To, [Part(From, To, [], [new HistoryGap(From, To)])], 45);
        (unknown.Calm, unknown.QuietHours, unknown.Recorded).Should().Be((null, 0, 0.0));
    }

    [Fact]
    public void AnAircraft_CountsAtItsLoudest_AndBreaksTheCalmAsLongAsItIsHeard()
    {
        var night = Night([Pass(From - 50, 100, 70, loudestAfter: 20)], [Pass(To - 10, 60, 70, "abc123", loudestAfter: 5)]);
        night.Passes.Should().ContainSingle().Which.Icao24.Should().Be("abc123");
        night.Calm.Should().Be(new NoiseCalm(From + 50, To - 10));
    }

    [Fact]
    public void Levels_AreThoseOfTheNightOnly()
    {
        var night = Night([], [], runs: [new NoiseRun(0, Enumerable.Repeat(60.0, 90).ToList()), new NoiseRun(600, Enumerable.Repeat(70.0, 30).ToList()), new NoiseRun(8 * 3600, [99])]);
        night.Above.Select(a => a.Minutes).Should().Equal(2, 0.5, 0.5);
        night.Leq_dB.Should().Be(Math.Round(10 * Math.Log10((90 * 1e6 + 30 * 1e7) / (8 * 3600)), 1));
    }

    [Fact]
    public void AStationThatCountsLouderAircraftOnly_DoesNotSayZero()
        => Night([], [Pass(Midnight, 20, 71)], passLevel: 65).Above.Select(a => a.Passes).Should().Equal(null, 1, 1);
}

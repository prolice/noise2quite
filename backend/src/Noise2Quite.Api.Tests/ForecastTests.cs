using FluentAssertions;
using Noise2Quite.Api.Forecast;

namespace Noise2Quite.Api.Tests;

/// <summary>What is forecast from the past days and the wind expected.</summary>
public class ForecastTests
{
    private const double Runway = 65;
    private static readonly DateOnly Monday = new(2026, 12, 28);

    /// <summary>One arrival and two departures at each hour from 6 to 22, all in one direction.</summary>
    private static DayTraffic Day(bool first, double windFrom, int times = 1)
    {
        var moves = Enumerable.Range(0, 24).Select(h => h is < 6 or > 22 ? new int[4] : first ? new[] { times, 2 * times, 0, 0 } : [0, 0, times, 2 * times]).ToArray();
        // West: hears the departures of the second direction and the arrivals of the first one.
        int Heard(int h) => first ? moves[h][0] : moves[h][3];
        var hours = Enumerable.Range(0, 24).Select(Heard).ToArray();
        return new DayTraffic(Enumerable.Repeat(true, 24).ToArray(), moves, Enumerable.Repeat(HourWind.Of(windFrom, 10, false), 24).ToArray(),
            new() { ["W"] = new StationTraffic("w1", first ? [hours.Sum(), 0, 0, 0] : [0, 0, 0, hours.Sum()], hours, new int[24]) });
    }

    private static List<(DateOnly, DayTraffic)> Past(params DayTraffic[] days) => days.Select((d, i) => (Monday.AddDays(i - days.Length), d)).ToList();
    private static DayForecast? Make(List<(DateOnly, DayTraffic)> past, HourWind? wind, string series = "w1")
        => Forecaster.Make(Monday, past, new Dictionary<string, string> { ["W"] = series }, Runway, _ => wind, 0, null, false);

    private static readonly DayTraffic[] BothDirections = [Day(true, 70), Day(false, 240), Day(false, 250), Day(true, 60), Day(false, 230), Day(false, 240), Day(true, 80), Day(false, 220)];

    [Fact]
    public void TheWind_SaysWhetherAStationHearsTakeoffsOrLandings()
    {
        var west = Make(Past(BothDirections), HourWind.Of(240, 12, false))!;
        west.Blocks[3].First.Should().BeLessThan(0.05);
        var noon = west.Stations["W"][3]!;
        noon.Departures.Should().BeApproximately(6, 0.4, "2 each hour");
        noon.Arrivals.Should().BeLessThan(0.3);
        west.Stations["W"][0]!.Passes.Should().Be(0, "nothing flies at night");

        var east = Make(Past(BothDirections), HourWind.Of(70, 12, false))!.Stations["W"][3]!;
        east.Arrivals.Should().BeApproximately(3, 0.3);
        east.Departures.Should().BeLessThan(0.5);
    }

    [Fact]
    public void ADirectionNeverSeen_IsNotInvented()
    {
        var past = Past([.. Enumerable.Range(0, 8).Select(_ => Day(false, 240))]);
        Make(past, HourWind.Of(65, 25, false))!.Stations["W"][3].Should().BeNull();
        Make(past, HourWind.Of(240, 10, false))!.Stations["W"][3]!.Passes.Should().Be(6);
        // No wind known: the direction usually seen.
        Make(past, null)!.Blocks[3].Should().Be(new BlockWind(null, 0));
    }

    [Fact]
    public void AMovedStation_AndAPastTooShort_GiveNoForecast()
    {
        Make(Past(BothDirections), null, series: "w2").Should().BeNull();
        Make(Past(BothDirections[..6]), null).Should().BeNull();
    }

    [Fact]
    public void HoursWithoutData_AreNotCountedAsQuiet()
    {
        var holed = Day(false, 240);
        for (var h = 9; h < 12; h++) (holed.Known[h], holed.Moves[h], holed.Stations["W"].Hours[h]) = (false, new int[4], 0);
        Make(Past(Day(false, 240), Day(false, 240), Day(false, 240), holed, Day(false, 240), Day(false, 240), Day(false, 240)), HourWind.Of(240, 10, false))!
            .Stations["W"][3]!.Passes.Should().Be(6);
        Forecaster.Heard(holed, holed.Stations["W"])[3].Should().BeNull();
        Forecaster.Heard(holed, holed.Stations["W"])[4].Should().Be(6);
    }

    [Theory]
    [InlineData(4, Busy.Calm)]
    [InlineData(5, Busy.Medium)]
    [InlineData(14, Busy.Medium)]
    [InlineData(15, Busy.Busy)]
    public void Levels(int passes, Busy level) => Forecaster.LevelOf(passes).Should().Be(level);

    /// <summary>In the form of aviationweather.gov.</summary>
    private const string Bulletin = """
        [{"icaoId":"EBCI","issueTime":"2026-12-29T05:00:00.000Z","validTimeFrom":1000000,"validTimeTo":1100000,"rawTAF":"TAF EBCI","fcsts":[
          {"timeFrom":1000000,"timeTo":1040000,"timeBec":null,"fcstChange":null,"probability":null,"wdir":230,"wspd":12},
          {"timeFrom":1010000,"timeTo":1020000,"timeBec":null,"fcstChange":"TEMPO","probability":30,"wdir":50,"wspd":30},
          {"timeFrom":1040000,"timeTo":1080000,"timeBec":1050000,"fcstChange":"BECMG","probability":null,"wdir":"VRB","wspd":3},
          {"timeFrom":1060000,"timeTo":1070000,"timeBec":null,"fcstChange":"PROB","probability":40,"wdir":90,"wspd":20},
          {"timeFrom":1080000,"timeTo":1100000,"timeBec":null,"fcstChange":"FM","probability":null,"wdir":65,"wspd":10}]}]
        """;

    [Fact]
    public void Bulletin_GivesTheWindExpected_NotTheOneOnlyPossible()
    {
        var taf = Taf.Read(Bulletin)!;
        double? Along(long utc) => taf.WindAt(utc) is { } w ? Math.Round(w.Along(230), 1) : null;
        Along(999_999).Should().BeNull();
        Along(1_015_000).Should().Be(12, "TEMPO is only possible");
        Along(1_044_000).Should().Be(12, "the change is not half done");
        Along(1_046_000).Should().Be(0, "variable");
        Along(1_065_000).Should().Be(0);
        taf.WindAt(1_090_000)!.Along(65).Should().BeApproximately(10, 0.01);
        Along(1_100_000).Should().BeNull();
        foreach (var nothing in new[] { "", "[]", "{\"status\":\"error\"}" }) Taf.Read(nothing).Should().BeNull();
    }
}

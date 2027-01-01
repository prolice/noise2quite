using System.Text.Json;
using FluentAssertions;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>Two runways side by side have the same direction: a flight ends on the one it is in line with.</summary>
public sealed class ParallelRunwayTests
{
    // From west to east: the north runway lies 0.002° (222 m) from the south one. One exit on each.
    private static GroundMap Map(bool northFirst)
    {
        const string north = """{"name":"09L/27R","from":[50.002,5.000],"to":[50.002,5.040]}""", south = """{"name":"09R/27L","from":[50.000,5.000],"to":[50.000,5.040]}""";
        var json = $$"""
            {"nodes":[[50.0,5.0],[50.0,5.030],[50.0,5.040],[49.999,5.030],[50.002,5.0],[50.002,5.030],[50.002,5.040],[50.003,5.030]],
             "edges":[[0,1,1],[1,2,1],[1,3,0],[4,5,1],[5,6,1],[5,7,0]],
             "runways":[{{(northFirst ? north + "," + south : south + "," + north)}}],"stands":[]}
            """;
        return new GroundMap(JsonDocument.Parse(json).RootElement);
    }

    [Theory]
    [InlineData(50.0001, 1, true)]  [InlineData(50.0001, 1, false)]  [InlineData(50.0019, 1, true)]  [InlineData(50.0019, 1, false)]
    [InlineData(50.0001, -1, true)] [InlineData(50.0001, -1, false)] [InlineData(50.0019, -1, true)] [InlineData(50.0019, -1, false)]
    public void AFlight_EndsOnTheRunwayItIsInLineWith(double lat, int direction, bool northFirst)
    {
        // A landing seen last before the runway, or a takeoff seen first after it, both to the east.
        var last  = new TrajectoryPoint(DateTime.UnixEpoch, lat, direction > 0 ? 4.98 : 5.05, 100, 70, 90.3, OnGround: false, IsOutlier: false, VerticalRateMs: direction > 0 ? -3.6 : 8);
        var added = FlightEndEstimator.ToStand(last, direction, Map(northFirst), null, 0);

        added.Should().NotBeEmpty();
        added.Where(p => p.OnGround).Should().OnlyContain(p => Math.Abs(p.Lat - (lat > 50.001 ? 50.002 : 50.0)) < 0.0001);
    }
}

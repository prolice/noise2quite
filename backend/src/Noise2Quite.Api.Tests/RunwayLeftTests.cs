using Noise2Quite.Api.Corridors;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Tests;

/// <summary>A made-up airport with two runways side by side, 0.8 NM apart, and a third one across.</summary>
public sealed class RunwayLeftTests
{
    private static readonly (double Lat, double Lon) Airport = (50, 4);
    private static (double Lat, double Lon) At(double eastNm, double northNm)
        => (Airport.Lat + northNm / RouteLine.NmPerDegree, Airport.Lon + eastNm / (RouteLine.NmPerDegree * Math.Cos(Airport.Lat * Math.PI / 180)));
    private static RunwayEnd End(string id, double east, double north, double bearing) { var (lat, lon) = At(east, north); return new RunwayEnd(id, lat, lon, bearing); }

    private static readonly AirportRunway[] Runways =
    [
        new("09L/27R", 3000, 45, [End("09L", -0.8, 0.8, 90), End("27R", 0.8, 0.8, 270)]),
        new("09R/27L", 3000, 45, [End("09R", -0.8, 0, 90), End("27L", 0.8, 0, 270)]),
        new("18/36", 3000, 45, [End("18", 0, 1.2, 180), End("36", 0, -0.4, 0)]),
    ];
    private static readonly PublishedRoute
        R = new("NORTH 1R", "SID", "27R", [At(-0.8, 0.8), At(-4, 0.8), At(-4, 12)]),
        L = new("NORTH 1L", "SID", "27L", [At(-0.8, 0), At(-4, 0.8), At(-4, 12)]),
        Ils = new("ILS 27L", "APP", "27L", [At(9, 0), At(0.8, 0)]);

    /// <summary>Takes off to the west from 27R or 27L, and joins the other side early.</summary>
    private static List<FlightSample> West(double north, double drift, double from = 0)
        => [.. Enumerable.Range(0, 40).Select(i => i * 0.1).Where(s => s >= from).Select(s =>
            { var (lat, lon) = At(0.5 - s, north + (s > 1.4 ? drift * (s - 1.4) : 0)); return new FlightSample(1000 + s * 20, lat, lon, 400 * s); })];

    [Fact]
    public void ADeparture_BelongsToTheRunwayItLeft_EvenWhenItThenJoinsTheOtherAxis()
    {
        Assert.Equal("27R", RunwayLeft.Of(West(0.8, -0.5), Runways, Airport));
        Assert.Equal("27L", RunwayLeft.Of(West(0, 0.5), Runways, Airport));
        Assert.Equal("36", RunwayLeft.Of([.. Enumerable.Range(0, 20).Select(i => { var (lat, lon) = At(0, -0.2 + i * 0.1); return new FlightSample(i, lat, lon, i * 50); })], Runways, Airport));
    }

    [Fact]
    public void AFlightFirstHeardFarAway_DoesNotSayItsRunway()
    {
        Assert.Null(RunwayLeft.Of(West(0.8, 0, from: 3.6), Runways, Airport));
        Assert.Null(RunwayLeft.Of(West(0.4, 0), Runways, Airport));
        Assert.Null(RunwayLeft.Of([], Runways, Airport));
    }

    [Fact]
    public void OnlyTheRoutesOfThatRunway_AreCompared()
    {
        PublishedRoute[] all = [R, L, Ils];
        Assert.Equal([R, Ils], RunwayLeft.Routes(all, "27R"));
        Assert.Equal(all, RunwayLeft.Routes(all, null));
        Assert.Equal(all, RunwayLeft.Routes(all, "18"));       // no route for it: the nearest of all, as before
    }

    [Theory]
    [InlineData("04L/R", "04L", true)]
    [InlineData("04L/R", "04R", true)]
    [InlineData("04L/R", "22L", false)]
    [InlineData("25R", "25L", false)]
    [InlineData("", "25L", true)]
    public void ARouteMayServeTwoRunways(string route, string end, bool serves) => Assert.Equal(serves, RunwayLeft.Serves(route, end));

    [Fact]
    public void TheRunwayMatters_OnlyWhereRunwaysSideBySideHaveTheirOwnRoutes()
    {
        Assert.True(RunwayLeft.Matters([R, L]));
        Assert.False(RunwayLeft.Matters([R with { Runway = "27L/R" }, Ils]));
        Assert.False(RunwayLeft.Matters([R with { Runway = "24" }, L with { Runway = "06" }]));
    }
}

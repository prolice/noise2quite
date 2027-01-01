using Noise2Quite.Api.Corridors;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Tests;

/// <summary>A made-up airport with two runways side by side, 0.8 NM apart, and a third one across.</summary>
public sealed class RunwayUsedTests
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
        Assert.Equal("27R", RunwayUsed.Of(West(0.8, -0.5), true, Runways, Airport));
        Assert.Equal("27L", RunwayUsed.Of(West(0, 0.5), true, Runways, Airport));
        Assert.Equal("36", RunwayUsed.Of([.. Enumerable.Range(0, 20).Select(i => { var (lat, lon) = At(0, -0.2 + i * 0.1); return new FlightSample(i, lat, lon, i * 50); })], true, Runways, Airport));
    }

    /// <summary>Lands to the west; its last miles are on one axis, whatever it did before.</summary>
    private static List<FlightSample> Landing(double north, double before, double until)
        => [.. Enumerable.Range(0, 100).Select(i => 10 - i * 0.1).Where(d => d >= until).Select(d =>
            { var (lat, lon) = At(0.8 + d, d > 4 ? before : north); return new FlightSample(5000 - d * 25, lat, lon, 318 * d); })];

    [Fact]
    public void ALanding_BelongsToTheRunwayOfItsLastPositions()
    {
        Assert.Equal("27L", RunwayUsed.Of(Landing(0, 0.8, 0.1), false, Runways, Airport));
        Assert.Equal("27R", RunwayUsed.Of(Landing(0.8, 0, 2), false, Runways, Airport));       // lost 2 NM before the threshold
        // At the end of its roll it hardly moves, and its positions go back and forth.
        List<FlightSample> stopped = [.. Landing(0, 0, 0.1), .. Enumerable.Range(0, 12).Select(i => { var (lat, lon) = At(0.3 + (i % 2) * 0.01, 0); return new FlightSample(6000 + i, lat, lon, 0); })];
        Assert.Equal("27L", RunwayUsed.Of(stopped, false, Runways, Airport));
        Assert.Null(RunwayUsed.Of(Landing(0, 0, 6), false, Runways, Airport));
    }

    [Fact]
    public void AnApproachFarAway_WithMorePositions_DoesNotPutTheRightOneAside()
    {
        // The right approach is judged on its last 6 miles; the flight came along the axis of 36, 12 NM off, for a long time.
        var far  = new PublishedRoute("ILS 36", "APP", "36", [At(0, -14), At(0, -0.4)]);
        var near = new PublishedRoute("ILS 27R", "APP", "27R", [At(9, 0.8), At(0.8, 0.8)]);
        List<FlightSample> flight = [.. Enumerable.Range(0, 400).Select(i => { var (lat, lon) = At(12, -6 + i * 0.015); return new FlightSample(i, lat, lon, 3000); }),
            .. Landing(0, 0, 0.1).Select(p => p with { Utc = p.Utc + 1000 })];
        Assert.Equal("ILS 27L", RouteConformance.Check(flight, false, [far, near, Ils], Airport, new CorridorSettings()).RouteId);
    }

    [Fact]
    public void AFlightFirstHeardFarAway_DoesNotSayItsRunway()
    {
        Assert.Null(RunwayUsed.Of(West(0.8, 0, from: 3.6), true, Runways, Airport));
        Assert.Null(RunwayUsed.Of(West(0.4, 0), true, Runways, Airport));
        Assert.Null(RunwayUsed.Of([], true, Runways, Airport));
    }

    [Fact]
    public void OnlyTheRoutesOfThatRunway_AreCompared()
    {
        PublishedRoute[] all = [R, L, Ils];
        Assert.Equal([R], RunwayUsed.Routes(all, true, "27R"));
        Assert.Equal([R, L], RunwayUsed.Routes(all, true, null));
        Assert.Equal([Ils], RunwayUsed.Routes(all, false, "27L"));
        Assert.Equal([R, L], RunwayUsed.Routes(all, true, "18"));       // no route for it: the nearest of all, as before
    }

    [Theory]
    [InlineData("04L/R", "04L", true)]
    [InlineData("04L/R", "04R", true)]
    [InlineData("04L/R", "22L", false)]
    [InlineData("25R", "25L", false)]
    [InlineData("", "25L", true)]
    public void ARouteMayServeTwoRunways(string route, string end, bool serves) => Assert.Equal(serves, RunwayUsed.Serves(route, end));

    [Fact]
    public void TheRunwayMatters_OnlyWhereRunwaysSideBySideHaveTheirOwnRoutes()
    {
        Assert.True(RunwayUsed.Matters([R, L]));
        Assert.False(RunwayUsed.Matters([R with { Runway = "27L/R" }, Ils]));
        Assert.False(RunwayUsed.Matters([R with { Runway = "24" }, L with { Runway = "06" }]));
    }
}

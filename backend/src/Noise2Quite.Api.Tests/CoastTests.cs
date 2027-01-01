using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Noise2Quite.Api.Corridors;
using Noise2Quite.Api.Endpoints;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>The land around an airport, made from a coastline, and the rule that an administrator turns on.</summary>
public sealed class CoastTests
{
    /// <summary>Near Nice: two ways from west to east along 43.6, the land to the north.</summary>
    internal const string OpenStreetMap = """
        {"elements":[
        {"type":"way","id":2,"nodes":[2,3],"geometry":[{"lat":43.6,"lon":7.3},{"lat":43.6,"lon":9.0}]},
        {"type":"way","id":1,"nodes":[1,2],"geometry":[{"lat":43.6,"lon":6.0},{"lat":43.6,"lon":7.3}]}]}
        """;
    private static readonly double[] Box = [0, 0, 10, 10];

    private static (long[], (double, double)[]) Way(params (double Lat, double Lon)[] points)
        => (points.Select(p => (long)(p.Lat * 1e6 + p.Lon * 1e3)).ToArray(), points);
    private static bool IsLand(double[][][]? land, double lat, double lon) => new LandReturnRule { Land = land! }.IsLand(lat, lon);

    [Fact]
    public void TheLandIsOnTheLeftOfTheLine()
    {
        var east = Coast.Land([Way((5, -1), (5, 11))], Box, (8, 5));       // towards the east: land to the north
        Assert.True(IsLand(east, 9, 1)); Assert.False(IsLand(east, 1, 1));
        var west = Coast.Land([Way((5, 11), (5, -1))], Box, (2, 5));
        Assert.True(IsLand(west, 1, 9)); Assert.False(IsLand(west, 9, 9));
    }

    [Fact]
    public void TwoShores_LeaveTheWaterBetweenThem()
    {
        // A strait: land south of 3 and north of 7.
        var land = Coast.Land([Way((3, 11), (3, 5), (3, -1)), Way((7, -1), (7, 11))], Box, (9, 5));
        Assert.Equal(2, land!.Length);
        Assert.True(IsLand(land, 1, 5)); Assert.False(IsLand(land, 5, 5)); Assert.True(IsLand(land, 9, 5));
        // A bay: the sea is south, and goes up to 8 in the middle.
        var bay = Coast.Land([Way((4, -1), (4, 4), (8, 5), (4, 6), (4, 11))], Box, (9, 5));
        Assert.True(IsLand(bay, 6, 1)); Assert.False(IsLand(bay, 6, 5)); Assert.True(IsLand(bay, 6, 9));
        // The coast leaves the box and comes back.
        var twice = Coast.Land([Way((5, -1), (5, 3), (-1, 3), (-1, 6), (5, 6), (5, 11))], Box, (9, 5));
        Assert.True(IsLand(twice, 1, 4.5)); Assert.False(IsLand(twice, 1, 1)); Assert.False(IsLand(twice, 1, 9));
    }

    [Fact]
    public void AnIsland_CountsWhenItIsLarge_OrHoldsTheAirport()
    {
        static (long[], (double, double)[]) Island(double lat, double lon, double half)
            => Way((lat - half, lon - half), (lat - half, lon + half), (lat + half, lon + half), (lat + half, lon - half), (lat - half, lon - half));
        var shore = Way((8, -1), (8, 11));
        var land  = Coast.Land([shore, Island(5, 5, .5), Island(2, 2, .01)], Box, (9, 5));
        Assert.True(IsLand(land, 5, 5)); Assert.False(IsLand(land, 2, 2)); Assert.False(IsLand(land, 5, 7));
        Assert.True(IsLand(Coast.Land([Island(2, 2, .01)], Box, (2, 2)), 2, 2));
        // One that the box cuts.
        Assert.True(IsLand(Coast.Land([Island(0, 5, 2)], Box, (1, 5)), 1, 5));
    }

    [Fact]
    public void ACoastThatCannotBeRight_IsRefused()
    {
        Assert.Null(Coast.Land([Way((5, -1), (5, 4))], Box, (8, 5)));       // it stops in the middle
        Assert.Null(Coast.Land([Way((5, -1), (5, 11))], Box, (2, 5)));      // the airport in the water
        Assert.Null(Coast.Land([], Box, (2, 5)));
    }

    [Fact]
    public void ALongLine_IsSimplified_WithoutMoving()
    {
        var land = Coast.Land([Way(Enumerable.Range(-10, 1100).Select(i => (5 + 0.0003 * (i % 2), i / 100.0)).ToArray())], Box, (8, 5))!;
        Assert.InRange(land.Single().Length, 4, 10);
        Assert.True(IsLand(land, 5.01, 5)); Assert.False(IsLand(land, 4.99, 5));
    }

    /// <summary>Turned on and off by airport, and nothing of it where nobody asked.</summary>
    [Fact]
    public async Task AnAdministrator_ReadsTheCoast_ThenTurnsTheCheckOn()
    {
        using var api = new ApiFactory("Development", ("TrackHistory:CosmosEndpoint", ""));
        var admin = await api.SignInAsync("admin", "Admin123!");
        async Task<AirportState> State(string icao) => (await admin.GetFromJsonAsync<List<AirportState>>("/api/admin/airports"))!.Single(a => a.Sheet.Icao == icao);
        Task<HttpResponseMessage> Choose(string icao, bool on, double ft) => admin.PutAsJsonAsync($"/api/admin/airports/{icao}/land-return", new LandReturnChoice(on, ft));

        Assert.Null((await State("EBCI")).LandReturn);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync("/api/admin/airports/EBCI/coast")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Choose("EBCI", true, 6000)).StatusCode);                                   // no coast
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync("/api/admin/airports/EBCI/coast", null)).StatusCode);      // not in the land of this answer
        Assert.Null((await State("EBCI")).LandReturn);

        // Nice comes with its own, turned on. Its limit changes online, its coast too; the limit stays.
        Assert.True((await State("LFMN")).LandReturn!.Enabled);
        (await Choose("LFMN", true, 8000)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.BadRequest, (await Choose("LFMN", true, 100)).StatusCode);
        var coast = await (await admin.PostAsync("/api/admin/airports/LFMN/coast", null)).Content.ReadFromJsonAsync<CoastAnswer>();
        Assert.Single(coast!.Land);
        Assert.Equal(new LandReturnChoice(true, 8000), (await State("LFMN")).LandReturn);
        var rules = (LandReturnRules)api.Services.GetService(typeof(LandReturnRules))!;
        Assert.Equal(8000, rules.Of("lfmn")!.MinFt);

        (await Choose("LFMN", false, 8000)).EnsureSuccessStatusCode();
        Assert.Null(rules.Of("LFMN"));
        Assert.Equal(new LandReturnChoice(false, 8000), (await State("LFMN")).LandReturn);

        Assert.Equal(HttpStatusCode.Unauthorized, (await api.CreateClient().PostAsync("/api/admin/airports/LFMN/coast", null)).StatusCode);
    }
}

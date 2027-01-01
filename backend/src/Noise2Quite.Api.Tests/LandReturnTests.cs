using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Noise2Quite.Api.Corridors;
using Noise2Quite.Api.Services;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Tests;

/// <summary>Departures over the sea that come back over land. In the made-up rule, the land is north of latitude 43.6.</summary>
public sealed class LandReturnTests
{
    private static readonly LandReturnRule Rule = new() { Box = [43, 6, 44.5, 9], Land = [[[43.6, 6], [43.6, 9], [45, 9], [45, 6]]] };
    private static readonly LandReturnRule Nice = new LandReturnRules(ResourcePathResolverTests.CreateResolver()).Of("LFMN")!;

    /// <summary>South over the water down to <paramref name="south"/>, then north again; one position every 4 s, 0.3 NM apart.</summary>
    private static List<AltitudeSample> OutAndBack(Func<double, double?> pressureAt, double south = 43.4, double north = 43.9, double seaLevelMore = 0)
    {
        var flight = new List<AltitudeSample>();
        void Add(double lat) { var t = flight.Count * 4.0; var ft = pressureAt(t); flight.Add(new(1000 + t, lat, 7.2, ft, ft + seaLevelMore)); }
        for (var lat = 43.62; lat > south; lat -= 0.005) Add(lat);
        for (var lat = south; lat < north; lat += 0.005) Add(lat);
        return flight;
    }

    [Theory]
    [InlineData(12_000, LandReturnStatus.Above)]
    [InlineData(10_000, LandReturnStatus.Above)]
    [InlineData(9_925, LandReturnStatus.Above)]      // within the tolerance
    [InlineData(9_800, LandReturnStatus.Below)]
    [InlineData(6_000, LandReturnStatus.Below)]
    public void TheAltitudeIsReadAtTheCoast(double level, LandReturnStatus expected)
    {
        var back = LandReturn.Of(OutAndBack(_ => level), Rule)!;
        Assert.Equal(expected, back.Status);
        Assert.Equal(level, back.AltitudeFt!.Value, 3);
        Assert.Equal(10_000, back.LimitFt);
        Assert.Equal(43.6, back.Lat, 3);
        Assert.InRange(back.SeaNm, 23, 25);
    }

    [Fact]
    public void AClimbingFlight_IsInterpolatedBetweenTwoPositions()
    {
        var flight = OutAndBack(t => 100 * t);
        var back   = LandReturn.Of(flight, Rule)!;
        Assert.Equal(100 * (back.Utc - 1000), back.AltitudeFt!.Value, 3);
    }

    [Fact]
    public void TheFlightLevelIsCompared_NotTheHeightAboveTheSea()
    {
        // FL100 on a day of low pressure: 9 600 ft above the sea. Its crew flew what it was cleared to.
        var back = LandReturn.Of(OutAndBack(_ => 10_000, seaLevelMore: -400), Rule)!;
        Assert.Equal((LandReturnStatus.Above, 9_600), (back.Status, Math.Round(back.SeaLevelFt!.Value)));
        // Without it, the height above the sea is all there is.
        var other = OutAndBack(_ => 10_000, seaLevelMore: -400).Select(p => p with { PressureFt = null }).ToList();
        Assert.Equal(LandReturnStatus.Below, LandReturn.Of(other, Rule)!.Status);
    }

    [Fact]
    public void WithoutAReturn_ThereIsNothingToSay()
    {
        Assert.Null(LandReturn.Of(OutAndBack(_ => 5_000, north: 43.55), Rule));                         // still at sea
        Assert.Null(LandReturn.Of(OutAndBack(_ => 1_000, south: 43.59), Rule));                         // half a mile off the beach
        Assert.Null(LandReturn.Of(OutAndBack(_ => 5_000).Where(p => p.Lat > 43.6).ToList(), Rule with { Box = [43.61, 6, 44.5, 9] }));
        Assert.Null(LandReturn.Of(OutAndBack(_ => null), Rule));
        Assert.Null(LandReturn.Of([], Rule));
    }

    [Fact]
    public void ACapeBrushedForAFewSeconds_IsNotAReturn()
    {
        var flight = OutAndBack(_ => 5_000, north: 43.604);
        Assert.Null(LandReturn.Of(flight, Rule));
        Assert.NotNull(LandReturn.Of(flight, Rule with { MinSeconds = 0 }));
    }

    [Fact]
    public void AHoleAtTheCoast_IsUnknownOnlyWhenTheLimitIsCrossedInIt()
    {
        List<AltitudeSample> Hole(Func<double, double?> at) => OutAndBack(at).Where(p => p.Utc < 1100 || p.Lat is < 43.5 or > 43.7).ToList();
        var through = LandReturn.Of(Hole(t => 30 * t), Rule)!;
        Assert.Equal((LandReturnStatus.Unknown, null), (through.Status, through.AltitudeFt));
        Assert.Equal(LandReturnStatus.Below, LandReturn.Of(Hole(_ => 7_000), Rule)!.Status);
        Assert.Equal(LandReturnStatus.Above, LandReturn.Of(Hole(_ => 13_000), Rule)!.Status);
    }

    [Fact]
    public void TheLowestReturnIsKept()
    {
        var first  = OutAndBack(_ => 11_000, north: 43.7);
        var second = OutAndBack(_ => 8_000).Skip(5).Select(p => p with { Utc = p.Utc + 2000 });
        Assert.Equal((LandReturnStatus.Below, 8_000), (LandReturn.Of([.. first, .. second], Rule)!.Status, LandReturn.Of([.. first, .. second], Rule)!.AltitudeFt));
    }

    [Fact]
    public void Nice_HasTheRule_AndItsCoast()
    {
        Assert.InRange(Nice.MinFt, 1_000, 20_000);      // a setting: no test depends on its value
        Assert.True(Nice.IsLand(43.6597, 7.2244));      // the airport
        Assert.True(Nice.IsLand(43.7706, 7.2544));      // the hills behind the town
        Assert.True(Nice.IsLand(43.5804, 7.1251));      // Antibes
        Assert.False(Nice.IsLand(43.61, 7.3264));       // off Cap Ferrat
        Assert.False(Nice.IsLand(43.3, 7.3));
        Assert.Null(new LandReturnRules(ResourcePathResolverTests.CreateResolver()).Of("EBCI"));
    }

    [Fact]
    public void Nice_IsShipped_InPreparation()
    {
        var airport = new Airports(NullLogger<Airports>.Instance, ResourcePathResolverTests.CreateResolver()).Find("LFMN")!;
        Assert.Equal(("NCE", "Europe/Paris", false, false), (airport.Iata, airport.Timezone, airport.Open, airport.Nightly));
        Assert.Equal(["04L", "22R", "04R", "22L"], airport.Runways.SelectMany(r => r.Ends).Select(e => e.Id));
    }

    /// <summary>A flight saved by the agent, off runway 22R, round over the sea and back over Cap d'Antibes: what the API says of it.</summary>
    [Theory]
    [InlineData(-1_500, "Below")]
    [InlineData(1_500, "Above")]
    public async Task TheRouteCheckOfNice_GivesTheReturn(int fromLimit, string expected)
    {
        var level  = (int)Nice.MinFt + fromLimit;
        var folder = Path.Combine(Path.GetTempPath(), $"n2q-nice-{Guid.NewGuid():N}");
        try
        {
            var day   = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(-2);
            var start = new DateTimeOffset(day.ToDateTime(new TimeOnly(12, 0)), TimeSpan.Zero).ToUnixTimeSeconds();
            (double Lat, double Lon)[] corners = [(43.648, 7.200), (43.55, 7.20), (43.45, 7.30), (43.50, 7.25), (43.64, 7.06), (43.80, 6.95)];
            var points = new List<TracePoint>();
            for (var c = 1; c < corners.Length; c++)
                for (var i = 0; i < 20; i++)
                {
                    var (a, b) = (corners[c - 1], corners[c]);
                    points.Add(new(start + points.Count * 5, a.Lat + (b.Lat - a.Lat) * i / 20, a.Lon + (b.Lon - a.Lon) * i / 20, Math.Min(level, 300 + points.Count * 250), null, 250, null, null));
                }
            var tracks = PassageFinder.Find(new AircraftTrace("4ca24e", "A320", "EI-ABC", points), "LFMN", 43.665278, 7.215, 3.66, new TrackArea());
            Assert.Equal(TrackKind.Departure, Assert.Single(tracks).Kind);
            await new FolderTrackStore(folder).SaveAsync(new TrackDay("LFMN", day, "test", Enumerable.Repeat(360, 24).ToList(), [], tracks, Missing: 0), default);

            using var api = new ApiFactory("Development", ("TrackHistory:Folder", folder), ("TrackHistory:CosmosEndpoint", ""));
            var admin = await api.SignInAsync("admin", "Admin123!");
            (await admin.PutAsJsonAsync("/api/airports/LFMN/procedures?airport=LFMN", new
            {
                fixes = Array.Empty<object>(),
                procedures = new[] { new { id = "TEST 1A", kind = "SID", runway = "22L/R", via = Array.Empty<string>(), path = new[] { new[] { 43.648, 7.200 }, new[] { 43.55, 7.20 }, new[] { 43.45, 7.30 } } } },
            })).EnsureSuccessStatusCode();
            var answer = await admin.GetFromJsonAsync<JsonElement>($"/api/history/route-check?from={start - 3600}&to={start + 7200}&airport=LFMN");
            Assert.Equal(Nice.MinFt, answer.GetProperty("landReturnFt").GetDouble());
            var flight = Assert.Single(answer.GetProperty("flights").EnumerateArray());
            Assert.Equal("22L/R", flight.GetProperty("runway").GetString());   // a route of both runways keeps its name
            var back = flight.GetProperty("landReturn");
            Assert.Equal((expected, (double)level), (back.GetProperty("status").GetString(), back.GetProperty("altitudeFt").GetDouble()));
            Assert.InRange(back.GetProperty("lat").GetDouble(), 43.53, 43.62);
        }
        finally { if (Directory.Exists(folder)) Directory.Delete(folder, recursive: true); }
    }
}

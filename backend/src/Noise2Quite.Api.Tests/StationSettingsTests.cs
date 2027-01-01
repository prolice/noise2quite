using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

/// <summary>Settings of the stations: the default ones change nothing, the others change the level and the name of the series.</summary>
public sealed class StationSettingsTests : IDisposable
{
    private const string Password = "only-for-the-tests";
    private readonly ApiFactory _api = new("Development", ("RateLimiting:Login", "1000"));
    public void Dispose() => _api.Dispose();

    private static readonly VirtualNoisePoint Place = new("T1", "Test", 50.4478, 4.4158, true, 5, 80) { GroundM = 150 };

    private double Level(StationSettings settings, double lonOffset = 0.02, double rate = -3)
    {
        var computer = _api.Services.GetRequiredService<VirtualNoiseComputerService>();
        var aircraft = new AircraftState("abcdef", null, null, Longitude: Place.Lon + lonOffset, Latitude: Place.Lat, BaroAltitude: 700, Velocity: 80, OnGround: false, TrueTrack: 0, VerticalRate: rate);
        return computer.Compute([(DateTime.UtcNow, [aircraft])], place: Place with { Settings = settings })[0].Items[0].LpTotal_dB;
    }

    [Fact]
    public void Levels_FollowTheSettings()
    {
        var normal = Level(StationSettings.Default);
        Assert.True(normal > 30);
        Assert.Equal(normal + 3, Level(new StationSettings(CorrectionDb: 3)), 6);
        Assert.True(Level(new StationSettings(SoftGroundPercent: 0)) > normal, "hard ground absorbs nothing");
        Assert.NotEqual(normal, Level(new StationSettings(MicHeightM: 10)));
    }

    [Fact]
    public void SoftGroundOfLandings_LeavesTheDeparturesAlone()
    {
        var own = new StationSettings(SoftGroundLandingPercent: 75);
        Assert.True(Level(own) > Level(StationSettings.Default) + 0.1);
        Assert.Equal(Level(new StationSettings(SoftGroundPercent: 75)), Level(own), 6);
        Assert.Equal(Level(StationSettings.Default, rate: 10), Level(own, rate: 10), 6);

        Assert.Equal(0.75, own.SoftGroundFor(0, false), 6);
        Assert.Equal((1, 1, 1), (own.SoftGroundFor(10, false), own.SoftGroundFor(0, true), own.SoftGroundFor(null, false)));
        Assert.InRange(own.SoftGroundFor(1.5, false), 0.76, 0.99);
        Assert.Equal(0.5, new StationSettings(SoftGroundPercent: 50).SoftGroundFor(-3, false), 6);
    }

    [Fact]
    public void Zone_ChangesNoLevelAndNoSeries()
    {
        var cone = new ListeningCone(80, 5);
        Assert.Equal(Level(StationSettings.Default), Level(new StationSettings(Zone: "BesideRunway")), 6);
        Assert.Equal(NoiseSeries.Of("EBCI", Place, cone), NoiseSeries.Of("EBCI", Place with { Settings = new StationSettings(Zone: "Far") }, cone));
        Assert.EndsWith("t1l75", NoiseSeries.Of("EBCI", Place with { Settings = new StationSettings(SoftGroundLandingPercent: 75, Zone: "Far") }, cone));
        Assert.Null(new StationSettings(Zone: "Custom", SoftGroundLandingPercent: 0).Error());
        Assert.NotNull(new StationSettings(Zone: "Nowhere").Error());
        Assert.NotNull(new StationSettings(SoftGroundLandingPercent: 101).Error());
    }

    [Fact]
    public async Task Zone_GoesToItsStationOnly()
    {
        var admin  = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        var points = _api.Services.GetRequiredService<PointsDataService>();
        async Task Save(string[] ids, string? zoneOf, string? zone) => Assert.Equal(HttpStatusCode.NoContent, (await admin.PutAsJsonAsync("/api/admin/stations",
            new { pointIds = ids, coneHalfAngleDeg = 80, influenceRadiusKm = 5, zoneOf, settings = new { softGroundLandingPercent = 75, zone } })).StatusCode);
        await Save(["VNT119"], "VNT119", "BesideRunway");
        await Save(["VNT118", "VNT119"], "VNT118", "Far");
        Assert.Equal((75, "Far"), (points.Find("VNT118", null)!.Settings.SoftGroundLandingPercent, points.Find("VNT118", null)!.Settings.Zone));
        Assert.Equal("BesideRunway", points.Find("VNT119", null)!.Settings.Zone);

        var read = SitePoints.Read(await _api.CreateClient().GetStringAsync("/api/points"), 50.46, 4.45, 100).Single(p => p.Id == "VNT119");
        Assert.Equal(points.SeriesOf("EBCI", points.Find("VNT119", null)!), points.SeriesOf("EBCI", read));   // the night agent
        await Save(["VNT119"], "VNT119", null);
        Assert.Null(points.Find("VNT119", null)!.Settings.Zone);
    }

    [Fact]
    public void Series_KeepsItsName_WithTheDefaultSettings()
    {
        var cone = new ListeningCone(80, 5);
        Assert.Equal("EBCI|T1|50.44780|4.41580|80|5|m3|g150", NoiseSeries.Of("EBCI", Place, cone));
        Assert.Equal(NoiseSeries.Of("EBCI", Place, cone), NoiseSeries.Of("EBCI", Place with { Settings = new StationSettings() }, cone));
        StationSettings[] others = [new(MicHeightM: 6), new(SoftGroundPercent: 50), new(CorrectionDb: -1.5), new(PassLevelDb: 50), new(PassSeconds: 5)];
        Assert.Equal(6, others.Append(StationSettings.Default).Select(s => NoiseSeries.Of("EBCI", Place with { Settings = s }, cone)).Distinct().Count());
    }

    [Fact]
    public void Passes_NeedTheLevelAndTheTimeAsked()
    {
        int Count(StationSettings settings)
        {
            var (tracker, start) = (new NoisePassTracker(), new DateTime(2026, 12, 24, 12, 0, 0, DateTimeKind.Utc));
            for (var s = 0; s < 8; s++) tracker.Add("T1", "T1", start.AddSeconds(s), [new AircraftNoiseContribution("abcdef", null, 48, 1000)], settings);
            return tracker.Ended(DateTime.MaxValue).Count;
        }
        Assert.Equal(1, Count(StationSettings.Default));
        Assert.Equal(0, Count(new StationSettings(PassLevelDb: 50)));
        Assert.Equal(1, Count(new StationSettings(PassSeconds: 8)));
        Assert.Equal(0, Count(new StationSettings(PassSeconds: 9)));
    }

    [Theory]
    [InlineData(1, 100, 0, 45, 1), InlineData(4, 101, 0, 45, 1), InlineData(4, 100, 11, 45, 1), InlineData(4, 100, 0, 30, 1), InlineData(4, 100, 0, 45, 0), InlineData(double.NaN, 100, 0, 45, 1)]
    public void Settings_OutOfRange_AreRefused(double mic, double soft, double correction, double level, int seconds)
        => Assert.NotNull(new StationSettings(mic, soft, correction, level, seconds).Error());

    [Fact]
    public async Task Stations_AreChangedTogether_AndTheAgentReadsTheSame()
    {
        var admin = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        var asked = new { pointIds = new[] { "VNT101", "VNT102" }, coneHalfAngleDeg = 85, influenceRadiusKm = 4, settings = new { micHeightM = 6, softGroundPercent = 80, correctionDb = 1.5, passLevelDb = 50, passSeconds = 3 } };
        var other = _api.Services.GetRequiredService<PointsDataService>().Find("VNT103", null);
        Assert.Equal(HttpStatusCode.NoContent, (await admin.PutAsJsonAsync("/api/admin/stations", asked)).StatusCode);

        var read = SitePoints.Read(await _api.CreateClient().GetStringAsync("/api/points"), 50.46, 4.45, 100).ToDictionary(p => p.Id);
        var points = _api.Services.GetRequiredService<PointsDataService>();
        foreach (var id in asked.pointIds)
        {
            Assert.Equal(new StationSettings(6, 80, 1.5, 50, 3), read[id].Settings);
            Assert.Equal((85, 4), (read[id].ConeHalfAngleDeg, read[id].InfluenceRadiusKm));
            Assert.Equal(points.SeriesOf("EBCI", points.Find(id, null)!), points.SeriesOf("EBCI", read[id]));
        }
        Assert.Equal(other, points.Find("VNT103", null));
        Assert.Equal(StationSettings.Default, read["VNT103"].Settings);

        // The form of the map does not know them: it must not lose them.
        var f101 = points.Find("VNT101", null)!;
        (await admin.PutAsJsonAsync("/api/points/admin/VNT101", new { name = "New name", f101.Lat, f101.Lon, enabled = true, isPublic = true, coneHalfAngleDeg = 85, influenceRadiusKm = 4 })).EnsureSuccessStatusCode();
        Assert.Equal(("New name", f101.Settings), (points.Find("VNT101", null)!.Name, points.Find("VNT101", null)!.Settings));

        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PutAsJsonAsync("/api/admin/stations", asked with { pointIds = ["VNT104", "nothing"] })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PutAsJsonAsync("/api/admin/stations", asked with { coneHalfAngleDeg = 95 })).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await _api.CreateClient().PutAsJsonAsync("/api/admin/stations", asked)).StatusCode);
    }

    [Fact]
    public async Task PrivateStation_BecomesPublic_UnderTheIdAsked()
    {
        using (var scope = _api.Services.CreateScope())
            Assert.True((await scope.ServiceProvider.GetRequiredService<UserManager<AppUser>>()
                .CreateAsync(new AppUser { UserName = "ann", Email = "ann@example.com", AccessLevelId = 3 }, Password)).Succeeded);
        var (ann, admin, visitor) = (await _api.SignInAsync("ann", Password), await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword), _api.CreateClient());
        var added = await (await ann.PostAsJsonAsync("/api/points/admin", new { name = "Garden", lat = 50.47, lon = 4.45 })).Content.ReadFromJsonAsync<JsonElement>();
        var id = added.GetProperty("id").GetString()!;

        Assert.Equal(HttpStatusCode.Forbidden, (await ann.GetAsync("/api/admin/stations/private")).StatusCode);
        var listed = Assert.Single((await admin.GetFromJsonAsync<JsonElement>("/api/admin/stations/private")).EnumerateArray());
        Assert.Equal(("ann", id), (listed.GetProperty("owner").GetString(), listed.GetProperty("point").GetProperty("id").GetString()));

        // Configured like a public one, and still private.
        Assert.Equal(HttpStatusCode.NoContent, (await admin.PutAsJsonAsync("/api/admin/stations",
            new { pointIds = new[] { id }, coneHalfAngleDeg = 60, influenceRadiusKm = 3, settings = new { micHeightM = 10 } })).StatusCode);
        var kept = _api.Services.GetRequiredService<PointsDataService>().GetAllRaw().Single(p => p.Id == id);
        Assert.Equal((60, 3, new StationSettings(MicHeightM: 10), false), (kept.ConeHalfAngleDeg, kept.InfluenceRadiusKm, kept.Settings, kept.IsPublic));

        var publish = $"/api/admin/stations/private/{id}/publish";
        Assert.Equal(HttpStatusCode.Forbidden,  (await ann.PostAsJsonAsync(publish, new { id = "VNT120", name = "Garden" })).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,   (await admin.PostAsJsonAsync(publish, new { id = "vnt101", name = "Garden" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsJsonAsync(publish, new { id = "a b", name = "Garden" })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,   (await admin.PostAsJsonAsync("/api/admin/stations/private/VNT101/publish", new { id = "VNT120", name = "Garden" })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,   (await visitor.GetAsync($"/api/points/{id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent,  (await admin.PostAsJsonAsync(publish, new { id = "VNT120", name = "Rue du Jardin" })).StatusCode);

        var seen = await visitor.GetFromJsonAsync<JsonElement>("/api/points/VNT120");
        Assert.Equal("Rue du Jardin", seen.GetProperty("properties").GetProperty("name").GetString());
        Assert.False(seen.GetProperty("properties").GetProperty("isTemporary").GetBoolean());
        Assert.Equal(0, (await admin.GetFromJsonAsync<JsonElement>("/api/admin/stations/private")).GetArrayLength());
        Assert.Equal(0, (await ann.GetFromJsonAsync<JsonElement>("/api/points/admin")).GetProperty("privateCount").GetInt32());
    }
}

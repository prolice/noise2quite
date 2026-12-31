using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

/// <summary>A point added online is private, survives a new version of the application, and is limited in number.</summary>
public sealed class PrivatePointsTests : IAsyncLifetime
{
    private const int Member = 2, Premium = 3, PowerUser = 4;
    private const string Password = "only-for-the-tests";

    private readonly ApiFactory _api = new("Development", ("RateLimiting:Login", "1000"));
    private HttpClient _admin = null!, _ann = null!, _bob = null!, _visitor = null!;
    private string _annId = null!;

    public async Task InitializeAsync()
    {
        _annId   = await CreateAsync("ann", Premium);
        await CreateAsync("bob", PowerUser);
        _admin   = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        _ann     = await _api.SignInAsync("ann", Password);
        _bob     = await _api.SignInAsync("bob", Password);
        _visitor = _api.CreateClient();
    }

    public Task DisposeAsync() { _api.Dispose(); return Task.CompletedTask; }

    private async Task<string> CreateAsync(string name, int level)
    {
        using var scope = _api.Services.CreateScope();
        var user = new AppUser { UserName = name, Email = $"{name}@example.com", AccessLevelId = level };
        Assert.True((await scope.ServiceProvider.GetRequiredService<UserManager<AppUser>>().CreateAsync(user, Password)).Succeeded);
        return user.Id;
    }

    private PointsDataService Points => _api.Services.GetRequiredService<PointsDataService>();

    private static object Body(string name = "Home", bool isPublic = false, string? id = null, double lat = 50.47)
        => new { id, name, lat, lon = 4.45, enabled = true, influenceRadiusKm = 0, coneHalfAngleDeg = 0, isPublic };

    private static Task<HttpResponseMessage> AddAsync(HttpClient who, object body) => who.PostAsJsonAsync("/api/points/admin", body);

    private static async Task<string> AddedAsync(HttpClient who, object? body = null)
    {
        var answer = await AddAsync(who, body ?? Body());
        Assert.Equal(HttpStatusCode.Created, answer.StatusCode);
        return (await answer.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
    }

    private static async Task<bool> SeesAsync(HttpClient who, string id, string path = "/api/points")
        => (await who.GetStringAsync(path)).Contains(id);

    [Fact]
    public async Task ANewPoint_IsSeenByItsOwnerOnly()
    {
        var id = await AddedAsync(_ann);

        Assert.True(await SeesAsync(_ann, id));
        Assert.True(await SeesAsync(_ann, id, "/api/points/admin"));
        Assert.Equal(HttpStatusCode.OK, (await _ann.GetAsync($"/api/points/{id}")).StatusCode);

        foreach (var other in new[] { _visitor, _bob, _admin })
        {
            Assert.False(await SeesAsync(other, id));
            Assert.False(await SeesAsync(other, id, "/api/points/noise"));
            foreach (var path in new[] { "", "/noise", "/history", "/indicators" })
                Assert.Equal(HttpStatusCode.NotFound, (await other.GetAsync($"/api/points/{id}{path}")).StatusCode);
        }
        Assert.False(await SeesAsync(_admin, id, "/api/points/admin"));
        Assert.Equal(HttpStatusCode.NotFound, (await _admin.PostAsJsonAsync("/api/points/noise/debug", new
            { pointId = id, aircraft = new { icao24 = "4ca123", latitude = 50.47, longitude = 4.45, baroAltitude = 900.0 } })).StatusCode);
    }

    [Fact]
    public async Task TheOwner_IsNeitherSentNorAccepted()
    {
        var answer = await AddAsync(_ann, new { name = "Home", lat = 50.47, lon = 4.45, ownerId = "somebody", id = "F999" });
        var text   = await answer.Content.ReadAsStringAsync();

        Assert.DoesNotContain(_annId, text);
        Assert.DoesNotContain("owner", text, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("F999", text);     // the id of a private point is chosen by the server
        Assert.Contains(Points.GetAllRaw(), p => p.OwnerId == _annId);
        Assert.DoesNotContain(_annId, await _ann.GetStringAsync("/api/points/admin"));
    }

    [Fact]
    public async Task Nobody_ChangesThePointOfAnother()
    {
        var id = await AddedAsync(_ann);
        foreach (var other in new[] { _bob, _admin })
        {
            Assert.Equal(HttpStatusCode.NotFound, (await other.PutAsJsonAsync($"/api/points/admin/{id}", Body("Mine"))).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, (await other.DeleteAsync($"/api/points/admin/{id}")).StatusCode);
        }
        Assert.Equal(HttpStatusCode.OK, (await _ann.PutAsJsonAsync($"/api/points/admin/{id}", Body("Garden"))).StatusCode);
        Assert.Equal("Garden", Points.Find(id, _annId)!.Name);
        Assert.Equal(HttpStatusCode.NoContent, (await _ann.DeleteAsync($"/api/points/admin/{id}")).StatusCode);
        Assert.False(await SeesAsync(_ann, id));
    }

    [Fact]
    public async Task PublicPoints_BelongToTheAdministrators()
    {
        var shipped = Points.GetAllRaw()[0];
        foreach (var other in new[] { _ann, _bob })
        {
            Assert.Equal(HttpStatusCode.Forbidden, (await other.PutAsJsonAsync($"/api/points/admin/{shipped.Id}", Body(isPublic: true))).StatusCode);
            Assert.Equal(HttpStatusCode.Forbidden, (await other.DeleteAsync($"/api/points/admin/{shipped.Id}")).StatusCode);
            Assert.Equal(HttpStatusCode.Forbidden, (await AddAsync(other, Body(isPublic: true, id: "F900"))).StatusCode);
        }
        var own = await AddedAsync(_ann);
        Assert.Equal(HttpStatusCode.Forbidden, (await _ann.PutAsJsonAsync($"/api/points/admin/{own}", Body(isPublic: true))).StatusCode);

        Assert.Equal("F900", await AddedAsync(_admin, Body(isPublic: true, id: "F900")));
        Assert.True(await SeesAsync(_visitor, "F900"));
        Assert.Equal(HttpStatusCode.Conflict,   (await AddAsync(_admin, Body(isPublic: true, id: "f900"))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await AddAsync(_admin, Body(isPublic: true, id: "a/b"))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await _admin.PutAsJsonAsync("/api/points/admin/F900", Body())).StatusCode);

        var mine = await AddedAsync(_admin);
        Assert.False(await SeesAsync(_visitor, mine));
        Assert.Equal(HttpStatusCode.OK, (await _admin.PutAsJsonAsync($"/api/points/admin/{mine}", Body(isPublic: true))).StatusCode);
        Assert.True(await SeesAsync(_visitor, mine));
    }

    [Fact]
    public async Task TheLimit_IsTwo_AndAnAdministratorChangesIt()
    {
        await AddedAsync(_ann);
        var second = await AddedAsync(_ann);
        var refused = await AddAsync(_ann, Body());
        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Contains("the limit is 2", await refused.Content.ReadAsStringAsync());
        await AddedAsync(_bob);                              // each person has their own

        Assert.Equal(HttpStatusCode.Forbidden, (await SetLimitAsync(_ann, 9)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await SetLimitAsync(_admin, 51)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await SetLimitAsync(_admin, -1)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await SetLimitAsync(_admin, 3)).StatusCode);
        var third = await AddedAsync(_ann);

        Assert.Equal(HttpStatusCode.NoContent, (await SetLimitAsync(_admin, 0)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await AddAsync(_bob, Body())).StatusCode);
        Assert.True(await SeesAsync(_ann, second) && await SeesAsync(_ann, third));   // none is removed
        var list = await _ann.GetFromJsonAsync<JsonElement>("/api/points/admin");
        Assert.Equal((3, 0), (list.GetProperty("privateCount").GetInt32(), list.GetProperty("maxPrivate").GetInt32()));
    }

    private static Task<HttpResponseMessage> SetLimitAsync(HttpClient who, int max)
        => who.PutAsJsonAsync("/api/admin/private-points", new { maxPerUser = max });

    [Fact]
    public async Task TwoRequestsAtOnce_DoNotPassTheLimit()
    {
        var answers = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => AddAsync(_ann, Body())));
        Assert.Equal(2, answers.Count(a => a.StatusCode == HttpStatusCode.Created));
    }

    /// <summary>A new version brings the file back as it was shipped: only the database is kept.</summary>
    [Fact]
    public async Task ChangesSurviveANewVersion()
    {
        var before = Points.VisibleTo(null).ToList();
        var own    = await AddedAsync(_ann);
        await _admin.PutAsJsonAsync($"/api/points/admin/{before[0].Id}", Body("Renamed", isPublic: true));
        await _admin.DeleteAsync($"/api/points/admin/{before[1].Id}");
        await AddedAsync(_admin, Body(isPublic: true, id: "F900"));

        var restarted = ActivatorUtilities.CreateInstance<PointsDataService>(_api.Services);
        Assert.Null(restarted.Find(own, _annId));            // the file alone does not have it
        restarted.Reload();

        Assert.Equal("Home", restarted.Find(own, _annId)!.Name);
        Assert.Null(restarted.Find(own, null));
        Assert.Equal("Renamed", restarted.Find(before[0].Id, null)!.Name);
        Assert.Null(restarted.Find(before[1].Id, null));
        Assert.NotNull(restarted.Find("F900", null));
        Assert.Equal(before.Skip(2), restarted.VisibleTo(null).Where(p => before.Skip(2).Any(b => b.Id == p.Id)));
        Assert.Equal(before.Count, restarted.VisibleTo(null).Count);
    }

    [Fact]
    public async Task ADeletedPublicPoint_CanBeAddedAgain()
    {
        var id = Points.GetAllRaw()[0].Id;
        Assert.Equal(HttpStatusCode.NoContent, (await _admin.DeleteAsync($"/api/points/admin/{id}")).StatusCode);
        Assert.False(await SeesAsync(_visitor, $"\"{id}\""));
        Assert.Equal(id, await AddedAsync(_admin, Body("Back", isPublic: true, id: id)));
        Assert.Equal("Back", Points.Find(id, null)!.Name);
    }

    [Fact]
    public async Task AnotherAirport_HasItsOwnPoints()
    {
        var id = await AddedAsync(_ann);
        var antwerp = new AirportSheet { Icao = "EBAW", Name = "Antwerp International Airport", Lat = 51.1894, Lon = 4.4603, Timezone = "Europe/Brussels", ElevationM = 12 };
        await _api.Services.GetRequiredService<Airports>().SaveAsync(antwerp, default);

        // Being prepared: an administrator sees it, nobody else.
        Assert.Equal(HttpStatusCode.NotFound, (await _ann.GetAsync("/api/points?airport=EBAW")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await _admin.GetAsync("/api/points?airport=EBAW")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _admin.GetAsync("/api/points?airport=ZZZZ")).StatusCode);

        await _api.Services.GetRequiredService<Airports>().SaveAsync(antwerp with { Open = true }, default);
        Assert.DoesNotContain(id, await _ann.GetStringAsync("/api/points?airport=EBAW"));
        Assert.Contains(id, await _ann.GetStringAsync("/api/points?airport=EBCI"));
        Assert.Contains(id, await _ann.GetStringAsync("/api/points"));

        var list = (await _visitor.GetFromJsonAsync<List<ActiveAirportDto>>("/api/airports"))!;
        Assert.Equal(["EBAW", "EBCI"], list.Select(a => a.Icao).Order());
        Assert.Equal((true, true), (list.Single(a => a.Icao == "EBCI").Knows!.Forecast, list.Single(a => a.Icao == "EBCI").Knows!.Runways));
        Assert.Equal((false, false), (list.Single(a => a.Icao == "EBAW").Knows!.Stations, list.Single(a => a.Icao == "EBAW").Knows!.Forecast));
    }

    [Fact]
    public async Task DeletingAnAccount_DeletesItsPoints()
    {
        await AddedAsync(_ann);
        Assert.Equal(HttpStatusCode.NoContent, (await _admin.DeleteAsync($"/api/admin/users/{_annId}")).StatusCode);
        Assert.DoesNotContain(Points.GetAllRaw(), p => !p.IsPublic);
    }

    [Fact]
    public async Task WrongPoints_AreRefused()
    {
        Assert.Equal(HttpStatusCode.BadRequest, (await AddAsync(_ann, Body(" "))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await AddAsync(_ann, Body(new string('x', 101)))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await AddAsync(_ann, Body(lat: 91))).StatusCode);
    }

    private async Task<(HttpClient Client, string Id, string Refresh)> SignInMemberAsync()
    {
        var id     = await CreateAsync("eve", Member);
        var client = await _api.SignInAsync("eve", Password);
        return (client, id, await RefreshTokenAsync(client));
    }

    private static async Task<string> RefreshTokenAsync(HttpClient client)
        => (await (await client.PostAsJsonAsync("/api/auth/login", new { EmailOrUsername = "eve", Password })).Content
            .ReadFromJsonAsync<JsonElement>()).GetProperty("refreshToken").GetString()!;

    private void Ends(string owner, long inSeconds)
    {
        using (var scope = _api.Services.CreateScope())
            scope.ServiceProvider.GetRequiredService<AppDbContext>().NoisePoints.Where(p => p.OwnerId == owner)
                .ExecuteUpdate(p => p.SetProperty(x => x.ExpiresUtc, DateTimeOffset.UtcNow.ToUnixTimeSeconds() + inSeconds));
        Points.Reload();
    }

    private static bool Temporary(JsonElement point) => point.GetProperty("isTemporary").GetBoolean();

    /// <summary>A free account has everything a station offers, until it signs out.</summary>
    [Fact]
    public async Task APointOfAFreeAccount_EndsWithItsSession()
    {
        var (eve, id, refresh) = await SignInMemberAsync();
        var added = await (await AddAsync(eve, Body())).Content.ReadFromJsonAsync<JsonElement>();
        var point = added.GetProperty("id").GetString()!;
        Assert.True(Temporary(added));
        Assert.True(await SeesAsync(eve, point));
        Assert.Equal(HttpStatusCode.OK, (await eve.GetAsync($"/api/points/{point}/indicators")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _admin.GetAsync($"/api/points/{point}")).StatusCode);

        var edited = await (await eve.PutAsJsonAsync($"/api/points/admin/{point}", Body("Garden"))).Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(Temporary(edited));
        await AddedAsync(eve);
        Assert.Equal(HttpStatusCode.Conflict, (await AddAsync(eve, Body())).StatusCode);   // the same limit
        var kept = await AddedAsync(_ann);

        await _visitor.PostAsJsonAsync("/api/auth/revoke", new { refreshToken = "wrong" });
        Assert.True(await SeesAsync(eve, point));
        Assert.Equal(HttpStatusCode.NoContent, (await _visitor.PostAsJsonAsync("/api/auth/revoke", new { refreshToken = refresh })).StatusCode);
        Assert.False(await SeesAsync(eve, point));
        Assert.Equal(0, Points.PrivateCount(id));
        Assert.True(await SeesAsync(_ann, kept));
    }

    [Fact]
    public async Task ATemporaryPoint_StaysWhileThePageIsOpen_AndEndsAfterIt()
    {
        var (eve, id, refresh) = await SignInMemberAsync();
        var point = await AddedAsync(eve);

        Ends(id, inSeconds: 60);
        Assert.Equal(HttpStatusCode.OK, (await _visitor.PostAsJsonAsync("/api/auth/refresh", new { refreshToken = refresh })).StatusCode);
        Assert.InRange(Points.Find(point, id)!.ExpiresUtc!.Value - DateTimeOffset.UtcNow.ToUnixTimeSeconds(), 3500, 3600);

        Ends(id, inSeconds: 2);
        Assert.NotNull(Points.Find(point, id));
        await Task.Delay(3000);
        Assert.Null(Points.Find(point, id));                 // without waiting for a cleaning
        Assert.DoesNotContain(Points.GetAllRaw(), p => p.Id == point);
        Assert.Equal(0, Points.PrivateCount(id));
        await _visitor.PostAsJsonAsync("/api/auth/refresh", new { refreshToken = await RefreshTokenAsync(eve) });
        Assert.Null(Points.Find(point, id));                 // what has ended does not come back
        await AddedAsync(eve);
    }

    [Fact]
    public async Task APaidAccount_KeepsItsPoints_AndThoseItHadBefore()
    {
        var kept = await (await AddAsync(_ann, Body())).Content.ReadFromJsonAsync<JsonElement>();
        Assert.False(Temporary(kept));

        var (eve, id, refresh) = await SignInMemberAsync();
        var point = await AddedAsync(eve);
        await _admin.PutAsJsonAsync($"/api/admin/users/{id}/access-level", new { accessLevelId = Premium });
        var saved = await (await eve.PutAsJsonAsync($"/api/points/admin/{point}", Body())).Content.ReadFromJsonAsync<JsonElement>();
        Assert.False(Temporary(saved));
        await _visitor.PostAsJsonAsync("/api/auth/revoke", new { refreshToken = refresh });
        Assert.NotNull(Points.Find(point, id));
    }

    /// <summary>An administrator may already have given these permissions on the site.</summary>
    [Fact]
    public async Task TheMigration_AcceptsAPermissionAlreadyGiven()
    {
        var file = Path.Combine(Path.GetTempPath(), $"n2q-test-{Guid.NewGuid():N}.db");
        try
        {
            await using var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseSqlite($"Data Source={file}").Options);
            await db.GetService<IMigrator>().MigrateAsync("FixPermissionSeedDate");
            await db.Database.ExecuteSqlRawAsync("INSERT INTO AccessLevelPermissions (AccessLevelId, PermissionId) VALUES (3, 5)");
            await db.GetService<IMigrator>().MigrateAsync("PrivateNoisePoints");
            await db.Database.ExecuteSqlRawAsync("INSERT INTO AccessLevelPermissions (AccessLevelId, PermissionId) VALUES (2, 3), (2, 4), (2, 5)");
            await db.Database.MigrateAsync();
            Assert.Equal([1, 2, 3, 4, 5, 6, 14, 18], await db.AccessLevelPermissions.Where(p => p.AccessLevelId == 2).Select(p => p.PermissionId).Order().ToListAsync());
            Assert.Equal([3, 4, 5, 6], await db.AccessLevelPermissions.Where(p => p.PermissionId == 20).Select(p => p.AccessLevelId).Order().ToListAsync());
            Assert.Equal(1, await db.AccessLevelPermissions.CountAsync(p => p.AccessLevelId == 3 && p.PermissionId == 5));
            Assert.Equal(2, await db.AccessLevelPermissions.CountAsync(p => p.PermissionId == 19));
        }
        finally { SqliteConnection.ClearAllPools(); File.Delete(file); }
    }
}

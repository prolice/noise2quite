using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

/// <summary>The routes of the airport are loaded by an administrator and sent only to the accounts allowed to see them.</summary>
public sealed class AirportProceduresTests : IAsyncLifetime
{
    private const int Premium = 3, PowerUser = 4;
    private const string Password = "only-for-the-tests", Path = "/api/airports/EBCI/procedures";

    private readonly ApiFactory _api = new("Development", ("RateLimiting:Login", "1000"));
    private HttpClient _admin = null!, _premium = null!, _power = null!, _visitor = null!;
    private string _powerId = null!;

    public async Task InitializeAsync()
    {
        await CreateAsync("premium", Premium);
        _powerId = await CreateAsync("power", PowerUser);
        _admin   = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        _premium = await _api.SignInAsync("premium", Password);
        _power   = await _api.SignInAsync("power", Password);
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

    private static object File(object? path = null) => new
    {
        airac = "AIRAC 24 DEC 2026", secret = "not kept",
        fixes = new[] { new { id = "NIVOR", lat = 50.69, lon = 4.29, role = "iaf", note = "not kept" } },
        procedures = new[] { new { id = "CIV 7A", kind = "STAR", runway = "", via = new[] { "CIV", "NIVOR" }, path = path ?? new[] { new[] { 50.57, 3.83 }, new[] { 50.69, 4.29 } } } },
    };

    [Fact]
    public async Task Routes_AreSentToAdvancedAccountsOnly()
    {
        Assert.Equal(HttpStatusCode.NotFound, (await _admin.GetAsync(Path)).StatusCode);   // nothing loaded yet
        var loaded = await _admin.PutAsJsonAsync(Path, File());
        Assert.Equal(HttpStatusCode.OK, loaded.StatusCode);
        Assert.Equal(1, (await loaded.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("procedures").GetInt32());

        Assert.Equal(HttpStatusCode.Unauthorized, (await _visitor.GetAsync(Path)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await _premium.GetAsync(Path)).StatusCode);

        foreach (var allowed in new[] { _power, _admin })
        {
            var answer = await allowed.GetAsync(Path);
            Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
            Assert.True(answer.Headers.CacheControl!.NoStore);
            var text = await answer.Content.ReadAsStringAsync();
            Assert.Contains("CIV 7A", text);
            Assert.Contains("NIVOR", text);
            Assert.DoesNotContain("not kept", text);   // only what the map draws is stored
        }
        Assert.Equal(HttpStatusCode.OK, (await _power.GetAsync("/api/airports/ebci/procedures")).StatusCode);
    }

    [Fact]
    public async Task ARightTakenAway_StopsTheAnswerAtOnce()
    {
        await _admin.PutAsJsonAsync(Path, File());
        Assert.Equal(HttpStatusCode.OK, (await _power.GetAsync(Path)).StatusCode);

        using (var scope = _api.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<Noise2Quite.Api.Data.AppDbContext>();
            var permission = db.Permissions.Single(p => p.Code == PermissionCodes.ViewAirportProcedures);
            db.UserPermissionDenies.Add(new UserPermissionDeny { UserId = _powerId, PermissionId = permission.Id });
            db.SaveChanges();
        }
        Assert.Equal(HttpStatusCode.Forbidden, (await _power.GetAsync(Path)).StatusCode);   // the same token as before
    }

    [Fact]
    public async Task OnlyAnAdministrator_LoadsOrRemovesThem()
    {
        Assert.Equal(HttpStatusCode.Forbidden, (await _power.PutAsJsonAsync(Path, File())).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await _visitor.PutAsJsonAsync(Path, File())).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await _power.DeleteAsync(Path)).StatusCode);

        await _admin.PutAsJsonAsync(Path, File());
        Assert.Equal(HttpStatusCode.NoContent, (await _admin.DeleteAsync(Path)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _power.GetAsync(Path)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _admin.DeleteAsync(Path)).StatusCode);
    }

    [Fact]
    public async Task AFileTheMapCannotDraw_IsRefused()
    {
        Assert.Equal(HttpStatusCode.BadRequest, (await _admin.PutAsJsonAsync(Path, new[] { 1, 2 })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await _admin.PutAsJsonAsync(Path, new { fixes = new object[0] })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await _admin.PutAsJsonAsync(Path, File(new[] { new[] { 50.57, 3.83 } }))).StatusCode);              // one point is not a line
        Assert.Equal(HttpStatusCode.BadRequest, (await _admin.PutAsJsonAsync(Path, File(new[] { new[] { 95.0, 3.83 }, new[] { 50.69, 4.29 } }))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await _admin.PutAsync(Path, new StringContent("{ not json", System.Text.Encoding.UTF8, "application/json"))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await _admin.PutAsJsonAsync("/api/airports/EB/procedures", File())).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _admin.GetAsync(Path)).StatusCode);   // nothing was stored
    }

    [Fact]
    public async Task TheFileOfAnotherAirport_IsRefused()
    {
        object From(double lat, double lon) => new { fixes = Array.Empty<object>(), procedures = new[] { new { id = "LNO 9X", kind = "SID", runway = "06", path = new[] { new[] { lat, lon }, new[] { 50.59, 5.71 } } } } };
        Assert.Equal(HttpStatusCode.OK, (await _admin.PutAsJsonAsync(Path, From(50.46, 4.47))).StatusCode);

        var refused = await _admin.PutAsJsonAsync(Path, From(50.65, 5.46));     // Liège
        Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
        Assert.Contains("another one", await refused.Content.ReadAsStringAsync());
        Assert.Contains("4.47", await _admin.GetStringAsync(Path));             // the former routes stay
    }

    [Theory]
    [InlineData("04L/R", "04L/R")]
    [InlineData("24", "24")]
    [InlineData("04L/04R/22L", null)]
    public void Runway_IsKeptOrRefused_NeverDropped(string runway, string? kept)
    {
        var file = JsonSerializer.SerializeToElement(new { fixes = Array.Empty<object>(), procedures = new[] { new { id = "LNO 3R", kind = "SID", runway, path = new[] { new[] { 50.6, 5.4 }, new[] { 50.7, 5.5 } } } } });
        var json = Noise2Quite.Api.Services.AirportProceduresService.Clean(file, out _, out _, out _);
        Assert.Equal(kept, json is null ? null : JsonDocument.Parse(json).RootElement.GetProperty("procedures")[0].GetProperty("runway").GetString());
    }
}

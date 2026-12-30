using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models.Auth;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

public class AdminHierarchyTests : IAsyncLifetime
{
    private const int Member = 2, Admin = 5, SuperAdmin = 6;
    private const int ExportData = 8, DebugMode = 16;
    private const string Password = "only-for-the-tests";

    private readonly ApiFactory _api = new("Development", ("RateLimiting:Login", "1000"));
    private HttpClient _super = null!, _admin = null!;
    private string _superId = null!, _adminId = null!, _memberId = null!;

    public async Task InitializeAsync()
    {
        _adminId  = await CreateAsync("second", Admin);
        _memberId = await CreateAsync("member", Member);
        _super    = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        _admin    = await _api.SignInAsync("second", Password);
        _superId  = await DbAsync(db => db.Users.Where(u => u.UserName == "admin").Select(u => u.Id).SingleAsync());
    }

    public Task DisposeAsync()
    {
        _api.Dispose();
        return Task.CompletedTask;
    }

    private async Task<string> CreateAsync(string name, int level)
    {
        using var scope = _api.Services.CreateScope();
        var user   = new AppUser { UserName = name, Email = $"{name}@example.com", AccessLevelId = level };
        var result = await scope.ServiceProvider.GetRequiredService<UserManager<AppUser>>().CreateAsync(user, Password);
        Assert.True(result.Succeeded);
        return user.Id;
    }

    private async Task<T> DbAsync<T>(Func<AppDbContext, Task<T>> read)
    {
        using var scope = _api.Services.CreateScope();
        return await read(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    private Task<int> LevelOfAsync(string id)
        => DbAsync(db => db.Users.Where(u => u.Id == id).Select(u => u.AccessLevelId).SingleAsync());

    private static async Task<HttpStatusCode> LevelAsync(HttpClient who, string id, int level)
        => (await who.PutAsJsonAsync($"/api/admin/users/{id}/access-level", new { AccessLevelId = level })).StatusCode;

    private static async Task<HttpStatusCode> OverrideAsync(HttpClient who, string id, int permission, string type)
        => (await who.PostAsJsonAsync($"/api/admin/users/{id}/permissions", new { PermissionId = permission, Type = type })).StatusCode;

    [Fact]
    public async Task Admin_CannotRaiseAnyoneAboveThemselves()
    {
        Assert.Equal(HttpStatusCode.Forbidden, await LevelAsync(_admin, _adminId, SuperAdmin));
        Assert.Equal(HttpStatusCode.Forbidden, await LevelAsync(_admin, _memberId, SuperAdmin));
        Assert.Equal(Admin,  await LevelOfAsync(_adminId));
        Assert.Equal(Member, await LevelOfAsync(_memberId));

        Assert.Equal(HttpStatusCode.NoContent, await LevelAsync(_admin, _memberId, Admin));
    }

    [Fact]
    public async Task Admin_CannotTouchASuperAdministrator()
    {
        var id = await CreateAsync("boss", SuperAdmin);

        Assert.Equal(HttpStatusCode.Forbidden, await LevelAsync(_admin, id, Member));
        Assert.Equal(HttpStatusCode.Forbidden, await OverrideAsync(_admin, id, DebugMode, "Deny"));
        Assert.Equal(HttpStatusCode.Forbidden, (await _admin.DeleteAsync($"/api/admin/users/{id}")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await _admin.PostAsync($"/api/admin/users/{id}/reset-password", null)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden,
            (await _admin.PutAsJsonAsync($"/api/admin/users/{id}/status", new { Status = "Disabled" })).StatusCode);

        Assert.Equal(SuperAdmin, await LevelOfAsync(id));
    }

    [Fact]
    public async Task Nobody_GivesAPermissionTheyLack()
    {
        Assert.Equal(HttpStatusCode.NoContent, await OverrideAsync(_super, _adminId, ExportData, "Deny"));
        var admin = await _api.SignInAsync("second", Password);

        Assert.Equal(HttpStatusCode.Forbidden, await OverrideAsync(admin, _memberId, ExportData, "Grant"));
        Assert.Equal(HttpStatusCode.Forbidden, (await admin.DeleteAsync($"/api/admin/users/{_adminId}/permissions/{ExportData}")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, await LevelAsync(admin, _memberId, Admin));
        Assert.Equal(HttpStatusCode.Forbidden, (await admin.PostAsync($"/api/admin/access-levels/{Member}/permissions/{ExportData}", null)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, await OverrideAsync(admin, _memberId, DebugMode, "Grant"));

        // Another administrator who still has it could otherwise be taken over.
        var peer = await CreateAsync("peer", Admin);
        Assert.Equal(HttpStatusCode.Forbidden, (await admin.PostAsync($"/api/admin/users/{peer}/reset-password", null)).StatusCode);
    }

    [Fact]
    public async Task LastSuperAdministrator_Stays()
    {
        Assert.Equal(HttpStatusCode.Conflict, await LevelAsync(_super, _superId, Member));
        Assert.Equal(HttpStatusCode.Conflict, await OverrideAsync(_super, _superId, 11, "Deny"));

        await CreateAsync("boss", SuperAdmin);
        Assert.Equal(HttpStatusCode.NoContent, await LevelAsync(_super, _superId, Member));
    }

    [Fact]
    public async Task DisabledSuperAdministrator_DoesNotCountAsAnotherOne()
    {
        var boss = await CreateAsync("boss", SuperAdmin);
        Assert.Equal(HttpStatusCode.NoContent,
            (await _super.PutAsJsonAsync($"/api/admin/users/{boss}/status", new { Status = "Disabled" })).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, await LevelAsync(_super, _superId, Member));
    }

    [Fact]
    public async Task Levels_FollowTheSameRules()
    {
        async Task<HttpStatusCode> Update(HttpClient who, int level, object body)
            => (await who.PutAsJsonAsync($"/api/admin/access-levels/{level}", body)).StatusCode;

        Assert.Equal(HttpStatusCode.Forbidden, await Update(_admin, SuperAdmin, new { SortOrder = 1 }));
        Assert.Equal(HttpStatusCode.Forbidden, await Update(_admin, Admin, new { SortOrder = 100 }));
        Assert.Equal(HttpStatusCode.Forbidden, (await _admin.PostAsJsonAsync("/api/admin/access-levels",
            new { Name = "Top", SortOrder = 100, PermissionIds = Array.Empty<int>() })).StatusCode);

        Assert.Equal(HttpStatusCode.Conflict, await Update(_super, SuperAdmin, new { PermissionIds = new[] { 1 } }));
        Assert.Equal(HttpStatusCode.Conflict, await Update(_super, SuperAdmin, new { SortOrder = 1 }));
        Assert.Equal(HttpStatusCode.Conflict,
            (await _super.DeleteAsync($"/api/admin/access-levels/{SuperAdmin}/permissions/11")).StatusCode);

        Assert.Equal(HttpStatusCode.NoContent, await Update(_admin, Member, new { PermissionIds = new[] { 1, ExportData } }));
        var member = await DbAsync(db => db.AccessLevelPermissions
            .Where(p => p.AccessLevelId == Member).Select(p => p.PermissionId).Order().ToListAsync());
        Assert.Equal([1, ExportData], member);
    }

    [Fact]
    public async Task RightsWithdrawnSinceTheToken_AreRefusedAtOnce()
    {
        Assert.Equal(HttpStatusCode.NoContent, await LevelAsync(_super, _adminId, Member));
        Assert.Equal(HttpStatusCode.Unauthorized, (await _admin.DeleteAsync($"/api/admin/users/{_memberId}")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await _admin.GetAsync("/api/admin/access-levels")).StatusCode);
        // Outside the admin routes too: the token of before said "administrator" for 15 more minutes.
        Assert.Equal(HttpStatusCode.Unauthorized, (await _admin.GetAsync("/api/user/profile")).StatusCode);
    }

    [Fact]
    public async Task ARaise_DoesNotSignThePersonOut()
    {
        var member = await _api.SignInAsync("member", Password);
        Assert.Equal(HttpStatusCode.NoContent, await LevelAsync(_super, _memberId, Admin));
        Assert.Equal(HttpStatusCode.OK, (await member.GetAsync("/api/user/profile")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, await OverrideAsync(_super, _memberId, 1, "Deny"));
        Assert.Equal(HttpStatusCode.Unauthorized, (await member.GetAsync("/api/user/profile")).StatusCode);
    }

    [Fact]
    public async Task ARightTakenFromALevel_IsRefusedAtOnce_WithoutSigningAnyoneOut()
    {
        const int address = 18;
        var client = _api.CreateClient();
        var tokens = (await (await client.PostAsJsonAsync("/api/auth/login", new { EmailOrUsername = "member", Password }))
            .Content.ReadFromJsonAsync<TokenResponse>())!;
        async Task<HttpStatusCode> ProfileAsync(string token)
        {
            client.DefaultRequestHeaders.Authorization = new("Bearer", token);
            return (await client.GetAsync("/api/user/profile")).StatusCode;
        }
        async Task RenewAsync() => tokens = (await (await client.PostAsJsonAsync("/api/auth/refresh", new { tokens.RefreshToken }))
            .EnsureSuccessStatusCode().Content.ReadFromJsonAsync<TokenResponse>())!;

        Assert.Equal(HttpStatusCode.OK, await ProfileAsync(tokens.AccessToken));
        Assert.Equal(HttpStatusCode.NoContent, (await _super.DeleteAsync($"/api/admin/access-levels/{Member}/permissions/{address}")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, await ProfileAsync(tokens.AccessToken));
        await RenewAsync();
        Assert.Equal(HttpStatusCode.OK, await ProfileAsync(tokens.AccessToken));

        // Given back: the new token, which carries it, is good at once.
        Assert.Equal(HttpStatusCode.NoContent, (await _super.PostAsync($"/api/admin/access-levels/{Member}/permissions/{address}", null)).StatusCode);
        await RenewAsync();
        Assert.Equal(HttpStatusCode.OK, await ProfileAsync(tokens.AccessToken));
    }

    [Fact]
    public async Task TheAccounts_AreShownOnlyToThoseWhoManageThem()
    {
        Assert.Equal(HttpStatusCode.NoContent, await OverrideAsync(_super, _memberId, 10, "Grant"));   // the admin panel, nothing else
        var viewer = await _api.SignInAsync("member", Password);
        Assert.Equal(HttpStatusCode.OK, (await viewer.GetAsync("/api/admin/access-levels")).StatusCode);
        foreach (var path in new[] { "users?page=1&pageSize=10", $"users/{_adminId}", $"users/{_adminId}/permissions" })
        {
            Assert.Equal(HttpStatusCode.Forbidden, (await viewer.GetAsync($"/api/admin/{path}")).StatusCode);
            Assert.Equal(HttpStatusCode.OK, (await _admin.GetAsync($"/api/admin/{path}")).StatusCode);
        }
    }

    [Fact]
    public async Task ChangesAndRefusals_AreWrittenToTheAuditLog()
    {
        var lines = new AuditLines();
        _api.Services.GetRequiredService<ILoggerFactory>().AddProvider(lines);

        await LevelAsync(_admin, _memberId, SuperAdmin);
        await LevelAsync(_admin, _memberId, 3);

        Assert.Collection(lines.Written,
            l => Assert.Contains($"REFUSED {_adminId} SetAccessLevel on {_memberId}", l),
            l => Assert.Contains($"{_adminId} SetAccessLevel on {_memberId} 2 -> 3", l));
    }
}

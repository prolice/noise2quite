using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models.Auth;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

/// <summary>What ends a session, and what does not.</summary>
public sealed class SessionTests : IAsyncLifetime
{
    private const string Password = "only-for-the-tests";
    private readonly ApiFactory _api = new("Development", ("RateLimiting:Login", "1000"));
    private string _id = null!;

    public async Task InitializeAsync()
    {
        using var scope = _api.Services.CreateScope();
        var user = new AppUser { UserName = "eve", Email = "eve@example.com", AccessLevelId = 2 };
        Assert.True((await scope.ServiceProvider.GetRequiredService<UserManager<AppUser>>().CreateAsync(user, Password)).Succeeded);
        _id = user.Id;
    }

    public Task DisposeAsync() { _api.Dispose(); return Task.CompletedTask; }

    private async Task<TokenResponse> SignInAsync()
        => (await (await _api.CreateClient().PostAsJsonAsync("/api/auth/login", new { EmailOrUsername = "eve", Password }))
            .EnsureSuccessStatusCode().Content.ReadFromJsonAsync<TokenResponse>())!;

    private HttpClient With(TokenResponse session)
    {
        var client = _api.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", session.AccessToken);
        return client;
    }

    private async Task<HttpStatusCode> ProfileAsync(TokenResponse session) => (await With(session).GetAsync("/api/user/profile")).StatusCode;

    private async Task<TokenResponse?> RenewAsync(TokenResponse session)
    {
        var answer = await _api.CreateClient().PostAsJsonAsync("/api/auth/refresh", new { session.RefreshToken });
        if (answer.StatusCode == HttpStatusCode.Unauthorized) return null;
        return await answer.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<TokenResponse>();
    }

    private async Task DbAsync(Func<AppDbContext, Task> work)
    {
        using var scope = _api.Services.CreateScope();
        await work(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    private async Task AssertOverAsync(TokenResponse session)
    {
        Assert.Equal(HttpStatusCode.Unauthorized, await ProfileAsync(session));
        Assert.Null(await RenewAsync(session));
    }

    [Fact]
    public async Task ChangedPassword_EndsEverySession_AndGivesANewOne()
    {
        var (here, elsewhere) = (await SignInAsync(), await SignInAsync());
        Assert.Equal(HttpStatusCode.OK, await ProfileAsync(elsewhere));

        var answer = await With(here).PutAsJsonAsync("/api/user/password", new { CurrentPassword = Password, NewPassword = "Another12345" });
        var next   = await answer.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<TokenResponse>();

        await AssertOverAsync(here);
        await AssertOverAsync(elsewhere);
        Assert.Equal(HttpStatusCode.OK, await ProfileAsync(next!));
        Assert.NotNull(await RenewAsync(next!));
    }

    [Fact]
    public async Task DisabledAccount_IsOutAtOnce_AndItsOldSessionsNeverComeBack()
    {
        var session = await SignInAsync();
        Assert.Equal(HttpStatusCode.OK, await ProfileAsync(session));
        var admin = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);

        foreach (var status in new[] { "Disabled", "Active" })
        {
            Assert.Equal(HttpStatusCode.NoContent, (await admin.PutAsJsonAsync($"/api/admin/users/{_id}/status", new { Status = status })).StatusCode);
            await AssertOverAsync(session);
        }
        Assert.Equal(HttpStatusCode.OK, await ProfileAsync(await SignInAsync()));
    }

    [Fact]
    public async Task DeletedAccount_IsOutAtOnce()
    {
        var session = await SignInAsync();
        Assert.Equal(HttpStatusCode.OK, await ProfileAsync(session));
        var admin = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        Assert.Equal(HttpStatusCode.NoContent, (await admin.DeleteAsync($"/api/admin/users/{_id}")).StatusCode);
        await AssertOverAsync(session);
    }

    private async Task<(HttpStatusCode, string)> DeleteAsync(HttpClient client, string confirmation)
    {
        var answer = await client.PostAsJsonAsync("/api/user/delete", new { Confirmation = confirmation });
        return (answer.StatusCode, await answer.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task OwnAccount_IsDeletedWithAllThatBelongsToIt_OncePasswordGiven()
    {
        var session = await SignInAsync();
        var client  = With(session);
        await client.PutAsJsonAsync("/api/user/preferences", new { preferences = new[] { new { Key = "a", JsonValue = "1" } } });
        await client.PostAsJsonAsync("/api/user/vnps", new { VnpId = "VNT101" });
        (await client.PostAsJsonAsync("/api/points/admin", new { Name = "Home", Lat = 50.47, Lon = 4.46 })).EnsureSuccessStatusCode();
        await DbAsync(async db =>
        {
            db.RouteProofs.Add(new() { UserId = _id, Icao = "EBCI", DocumentId = "SID01" });
            db.UserLogins.Add(new() { LoginProvider = "Google", ProviderKey = "g", UserId = _id });
            db.UserPermissionGrants.Add(new() { UserId = _id, PermissionId = 8 });
            db.UserPermissionDenies.Add(new() { UserId = _id, PermissionId = 1 });
            db.ExternalAuthCodes.Add(new() { UserId = _id, Code = "c", ExpiresAt = DateTimeOffset.UtcNow.AddMinutes(5) });
            await db.SaveChangesAsync();
        });
        _api.Services.GetRequiredService<SessionCheck>().Forget(_id);   // the rights were changed behind its back
        session = await SignInAsync();
        client  = With(session);

        Assert.Equal(HttpStatusCode.BadRequest, (await DeleteAsync(client, "wrong")).Item1);
        Assert.Equal(HttpStatusCode.OK, await ProfileAsync(session));
        Assert.Equal(HttpStatusCode.NoContent, (await DeleteAsync(client, Password)).Item1);

        await AssertOverAsync(session);
        await DbAsync(async db =>
        {
            // Every table that names an account, those added later too.
            foreach (var table in db.Model.GetEntityTypes())
                foreach (var column in table.GetProperties().Where(p => p.Name is "UserId" or "OwnerId"))
                {
                    var sql = $"SELECT COUNT(*) AS Value FROM \"{table.GetTableName()}\" WHERE \"{column.GetColumnName()}\" = '{_id}'";
                    Assert.True(0 == await db.Database.SqlQueryRaw<int>(sql).SingleAsync(), table.GetTableName());
                }
            Assert.False(await db.Users.AnyAsync(u => u.Id == _id));
        });
        Assert.DoesNotContain(_api.Services.GetRequiredService<Noise2Quite.Api.Services.PointsDataService>().GetAllRaw(), p => p.Name == "Home");
    }

    [Fact]
    public async Task AccountWithoutPassword_IsDeletedByTypingItsAddress()
    {
        var client = With(await SignInAsync());
        await DbAsync(db => db.Users.Where(u => u.Id == _id).ExecuteUpdateAsync(u => u.SetProperty(x => x.PasswordHash, (string?)null)));
        Assert.Equal(HttpStatusCode.BadRequest, (await DeleteAsync(client, "someone@example.com")).Item1);
        Assert.Equal(HttpStatusCode.NoContent, (await DeleteAsync(client, "Eve@example.com")).Item1);
    }

    [Fact]
    public async Task TheAdministratorsThatTheSiteNeeds_CannotDeleteThemselves()
    {
        var admin = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        Assert.Equal(HttpStatusCode.Conflict, (await DeleteAsync(admin, AdminSeeder.DevelopmentPassword)).Item1);

        await DbAsync(db => db.Users.ExecuteUpdateAsync(u => u.SetProperty(x => x.IsSystemAccount, false)));
        Assert.Equal(HttpStatusCode.Conflict, (await DeleteAsync(admin, AdminSeeder.DevelopmentPassword)).Item1);
    }

    [Fact]
    public async Task DeletingAnAccount_CannotBeUsedToGuessItsPassword()
    {
        var client = With(await SignInAsync());
        for (var i = 0; i < SignInThrottle.PerAddress; i++) Assert.Equal(HttpStatusCode.BadRequest, (await DeleteAsync(client, "wrong")).Item1);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await DeleteAsync(client, Password)).Item1);
    }

    [Fact]
    public async Task LostAnswer_CanBeAskedAgain_AndOnlyTheLastOneCounts()
    {
        var first  = await SignInAsync();
        var lost   = await RenewAsync(first);
        var second = await RenewAsync(first);
        var third  = await RenewAsync(first);
        Assert.NotNull(lost);
        Assert.NotNull(second);
        Assert.NotNull(third);
        await DbAsync(async db => Assert.Equal(1, await db.RefreshTokens.CountAsync(t => t.UserId == _id && t.RevokedAt == null)));
        Assert.NotNull(await RenewAsync(third));
    }

    [Fact]
    public async Task ReusedToken_EndsTheSession_WhenItsReplacementServed_OrAfterAMinute()
    {
        var first  = await SignInAsync();
        var second = await RenewAsync(first);
        var third  = await RenewAsync(second!);
        Assert.Null(await RenewAsync(first));
        Assert.Null(await RenewAsync(third!));

        var stolen = await SignInAsync();
        var next   = await RenewAsync(stolen);
        await DbAsync(async db =>
        {
            foreach (var t in await db.RefreshTokens.Where(t => t.RevokedAt != null).ToListAsync()) t.RevokedAt -= TimeSpan.FromMinutes(2);
            await db.SaveChangesAsync();
        });
        Assert.Null(await RenewAsync(stolen));
        Assert.Null(await RenewAsync(next!));
    }

    private Task EndsInAsync(TimeSpan left) => DbAsync(async db =>
    {
        foreach (var t in await db.RefreshTokens.Where(t => t.RevokedAt == null).ToListAsync()) t.ExpiresAt = DateTimeOffset.UtcNow + left;
        await db.SaveChangesAsync();
    });

    private async Task<TimeSpan> LeftAsync()
    {
        DateTimeOffset end = default;
        await DbAsync(async db => end = (await db.RefreshTokens.SingleAsync(t => t.UserId == _id && t.RevokedAt == null)).ExpiresAt);
        return end - DateTimeOffset.UtcNow;
    }

    [Fact]
    public async Task Session_LastsTwelveHoursFromTheSignIn_HoweverOftenItIsRenewed()
    {
        var session = await SignInAsync();
        Assert.InRange(await LeftAsync(), TimeSpan.FromHours(11.9), TimeSpan.FromHours(12));

        await EndsInAsync(TimeSpan.FromMinutes(5));
        for (var i = 0; i < 3; i++) session = (await RenewAsync(session))!;
        Assert.InRange(await LeftAsync(), TimeSpan.FromMinutes(4), TimeSpan.FromMinutes(5));
        // The access token does not outlive it either.
        var inside = new System.IdentityModel.Tokens.Jwt.JwtSecurityTokenHandler().ReadJwtToken(session.AccessToken).ValidTo;
        Assert.InRange(inside - DateTime.UtcNow, TimeSpan.FromMinutes(4), TimeSpan.FromMinutes(5));
        Assert.InRange(session.ExpiresAt - DateTimeOffset.UtcNow, TimeSpan.FromMinutes(4), TimeSpan.FromMinutes(5));

        await EndsInAsync(TimeSpan.FromSeconds(2));
        Assert.Null(await RenewAsync(session));
    }

    [Fact]
    public async Task SessionOpenedWhenItLastedSevenDays_IsShortened()
    {
        var session = await SignInAsync();
        await EndsInAsync(TimeSpan.FromDays(6));
        Assert.NotNull(await RenewAsync(session));
        Assert.InRange(await LeftAsync(), TimeSpan.FromHours(11.9), TimeSpan.FromHours(12));
    }

    [Fact]
    public async Task Cleanup_DeletesOnlyWhatHasExpired()
    {
        var kept = await SignInAsync();
        await DbAsync(async db =>
        {
            var now = DateTimeOffset.UtcNow;
            db.RefreshTokens.Add(new() { UserId = _id, TokenHash = "old", ExpiresAt = now.AddSeconds(-5) });
            db.ExternalAuthCodes.Add(new() { UserId = _id, Code = "old", ExpiresAt = now.AddSeconds(-5) });
            db.ExternalAuthCodes.Add(new() { UserId = _id, Code = "new", ExpiresAt = now.AddMinutes(5) });
            await db.SaveChangesAsync();

            Assert.Equal(2, await SessionCleanupService.PurgeAsync(db, now));
            Assert.False(await db.RefreshTokens.AnyAsync(t => t.TokenHash == "old"));
            Assert.Equal("new", (await db.ExternalAuthCodes.SingleAsync()).Code);
        });
        Assert.NotNull(await RenewAsync(kept));
    }
}

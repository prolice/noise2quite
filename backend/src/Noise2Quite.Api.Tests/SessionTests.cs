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

using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

public class LoginTests
{
    private static async Task<(HttpStatusCode Status, string Body)> LoginAsync(HttpClient client, string password, string user = "admin")
    {
        var answer = await client.PostAsJsonAsync("/api/auth/login", new { EmailOrUsername = user, Password = password });
        return (answer.StatusCode, await answer.Content.ReadAsStringAsync());
    }

    private static async Task UpdateAdminAsync(ApiFactory api, Action<AppUser> change)
    {
        using var scope = api.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        change(await db.Users.SingleAsync(u => u.UserName == "admin"));
        await db.SaveChangesAsync();
    }

    private static HttpClient From(ApiFactory api, string address)
    {
        var client = api.CreateClient();
        client.DefaultRequestHeaders.Add(ApiFactory.PeerHeader, address);
        return client;
    }

    [Fact]
    public async Task FiveFailures_StopTheAddressTheyComeFrom_AndNotTheOwner()
    {
        using var api = new ApiFactory("Development", ("RateLimiting:Login", "1000"));
        var guesser   = From(api, "203.0.113.1");

        var unknown = await LoginAsync(guesser, "whatever", "nobody");
        for (var i = 0; i < 5; i++) Assert.Equal(unknown, await LoginAsync(guesser, "wrong"));
        Assert.Equal(unknown, await LoginAsync(guesser, AdminSeeder.DevelopmentPassword));

        Assert.Equal(HttpStatusCode.OK, (await LoginAsync(From(api, "203.0.113.2"), AdminSeeder.DevelopmentPassword)).Status);
        Assert.Equal(unknown, await LoginAsync(guesser, AdminSeeder.DevelopmentPassword));
    }

    [Fact]
    public async Task AnOpenSession_DoesNotLetGuessThePassword()
    {
        using var api = new ApiFactory("Development", ("RateLimiting:Login", "1000"));
        var client    = await api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        async Task<HttpStatusCode> ChangeAsync(string current, string next = "four-unrelated-words")
            => (await client.PutAsJsonAsync("/api/user/password", new { CurrentPassword = current, NewPassword = next })).StatusCode;

        // A new password refused is no guess.
        for (var i = 0; i < 7; i++) Assert.Equal(HttpStatusCode.BadRequest, await ChangeAsync(AdminSeeder.DevelopmentPassword, "Password1234"));
        for (var i = 0; i < 5; i++) Assert.Equal(HttpStatusCode.BadRequest, await ChangeAsync("wrong"));
        Assert.Equal(HttpStatusCode.TooManyRequests, await ChangeAsync(AdminSeeder.DevelopmentPassword));
    }

    [Fact]
    public async Task SignIns_AreWrittenToTheAuditLog_WithoutWhatWasTyped()
    {
        using var api = new ApiFactory();
        var lines     = new AuditLines();
        api.Services.GetRequiredService<ILoggerFactory>().AddProvider(lines);
        var client = api.CreateClient();

        await LoginAsync(client, "secret-typed", "name-typed");
        await LoginAsync(client, "secret-typed");
        await LoginAsync(client, AdminSeeder.DevelopmentPassword);

        Assert.Collection(lines.Written,
            l => Assert.Contains("no such account", l),
            l => Assert.Contains("wrong password", l),
            l => Assert.Contains("logged in", l));
        Assert.DoesNotContain(lines.Written, l => l.Contains("typed"));
    }

    [Fact]
    public async Task DisabledAccount_GetsTheSameAnswerAsAnUnknownOne()
    {
        using var api = new ApiFactory();
        var client    = api.CreateClient();
        await UpdateAdminAsync(api, u => u.AccountStatus = AccountStatus.Disabled);

        var unknown = await LoginAsync(client, "whatever", "nobody");
        Assert.Equal(HttpStatusCode.Unauthorized, unknown.Status);
        Assert.Equal(unknown, await LoginAsync(client, AdminSeeder.DevelopmentPassword));
        Assert.Equal(unknown, await LoginAsync(client, "wrong"));
    }
}

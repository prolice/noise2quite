using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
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

    [Fact]
    public async Task FiveFailures_LockTheAccount_EvenForTheRightPassword()
    {
        using var api = new ApiFactory();
        var client    = api.CreateClient();

        var unknown = await LoginAsync(client, "whatever", "nobody");
        for (var i = 0; i < 5; i++) Assert.Equal(unknown, await LoginAsync(client, "wrong"));
        Assert.Equal(unknown, await LoginAsync(client, AdminSeeder.DevelopmentPassword));

        await UpdateAdminAsync(api, u => u.LockoutEnd = DateTimeOffset.UtcNow.AddSeconds(-1));
        Assert.Equal(HttpStatusCode.OK, (await LoginAsync(client, AdminSeeder.DevelopmentPassword)).Status);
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

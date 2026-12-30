using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models.Auth;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

public sealed class TwoFactorTests : IDisposable
{
    private const string Password = "only-for-the-tests";
    private readonly ApiFactory _api = new("Development", ("TwoFactor:RequiredForAdministrators", "true"),
        ("RateLimiting:Login", "1000"), ("RateLimiting:Sensitive", "1000"));

    public void Dispose() => _api.Dispose();

    /// <summary>What the application on the phone shows (RFC 6238), written here apart from the server.</summary>
    private static string CodeOf(string secret, int step = 0)
    {
        const string base32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        var bits = string.Concat(secret.Select(c => Convert.ToString(base32.IndexOf(c), 2).PadLeft(5, '0')));
        var key  = Enumerable.Range(0, bits.Length / 8).Select(i => Convert.ToByte(bits.Substring(i * 8, 8), 2)).ToArray();
        var time = BitConverter.GetBytes(DateTimeOffset.UtcNow.ToUnixTimeSeconds() / 30 + step);
        Array.Reverse(time);
        var hash = HMACSHA1.HashData(key, time);
        var at   = hash[^1] & 15;
        var n    = ((hash[at] & 127) << 24 | hash[at + 1] << 16 | hash[at + 2] << 8 | hash[at + 3]) % 1_000_000;
        return n.ToString("D6");
    }

    private HttpClient From(string address)
    {
        var client = _api.CreateClient();
        client.DefaultRequestHeaders.Add(ApiFactory.PeerHeader, address);
        return client;
    }

    private static void Use(HttpClient client, TokenResponse tokens)
        => client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokens.AccessToken);

    private static async Task<JsonElement> JsonAsync(HttpResponseMessage answer)
    {
        Assert.True(answer.IsSuccessStatusCode, $"{answer.StatusCode} {await answer.Content.ReadAsStringAsync()}");
        return await answer.Content.ReadFromJsonAsync<JsonElement>();
    }

    private async Task<HttpClient> MemberAsync(string name = "eve")
    {
        var client = _api.CreateClient();
        var answer = await client.PostAsJsonAsync("/api/auth/register", new { Email = $"{name}@example.com", Username = name, Password });
        Use(client, (await answer.Content.ReadFromJsonAsync<TokenResponse>())!);
        return client;
    }

    /// <summary>Turns it on in this session, which goes on.</summary>
    private static async Task<(string Secret, string[] Recovery)> TurnOnAsync(HttpClient client, string password = Password)
    {
        var secret = (await JsonAsync(await client.PostAsJsonAsync("/api/user/two-factor/setup", new { password }))).GetProperty("secret").GetString()!;
        // A code of the step before, so that those of now are still new for what follows.
        var answer = await client.PostAsJsonAsync("/api/user/two-factor/enable", new { code = CodeOf(secret, -1) });
        var on     = (await answer.Content.ReadFromJsonAsync<TwoFactorEnabled>())!;
        Use(client, on.Tokens);
        return (secret, on.RecoveryCodes.ToArray());
    }

    private static async Task<string> TicketAsync(HttpClient client, string user = "eve", string password = Password)
    {
        var first = await JsonAsync(await client.PostAsJsonAsync("/api/auth/login", new { EmailOrUsername = user, Password = password }));
        Assert.False(first.TryGetProperty("accessToken", out _));
        return first.GetProperty("twoFactorTicket").GetString()!;
    }

    private static Task<HttpResponseMessage> SecondAsync(HttpClient client, string ticket, string code)
        => client.PostAsJsonAsync("/api/auth/two-factor", new { ticket, code });

    private async Task DbAsync(Func<AppDbContext, Task> work)
    {
        using var scope = _api.Services.CreateScope();
        await work(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    [Fact]
    public async Task OnceOn_ThePasswordAloneGivesNoSession_AndACodeServesOnce()
    {
        var eve = await MemberAsync();
        var (secret, _) = await TurnOnAsync(eve);
        Assert.Equal(HttpStatusCode.OK, (await eve.GetAsync("/api/user/profile")).StatusCode);

        var ticket = await TicketAsync(eve);
        Assert.Equal(HttpStatusCode.BadRequest, (await SecondAsync(eve, ticket, "abcdef")).StatusCode);

        var code   = CodeOf(secret);
        var tokens = await (await SecondAsync(eve, ticket, $"{code[..3]} {code[3..]}")).Content.ReadFromJsonAsync<TokenResponse>();
        Assert.NotEmpty(tokens!.AccessToken);
        Assert.Equal(HttpStatusCode.BadRequest, (await SecondAsync(eve, await TicketAsync(eve), code)).StatusCode);
    }

    [Fact]
    public async Task TurningItOn_EndsTheOtherSessions()
    {
        var here  = await MemberAsync();
        var there = await _api.SignInAsync("eve", Password);
        await TurnOnAsync(here);
        Assert.Equal(HttpStatusCode.Unauthorized, (await there.GetAsync("/api/user/profile")).StatusCode);
    }

    [Fact]
    public async Task ItIsOnlyOnAfterARightCode_AndAsksForThePassword()
    {
        var eve = await MemberAsync();
        Assert.Equal(HttpStatusCode.BadRequest, (await eve.PostAsJsonAsync("/api/user/two-factor/setup", new { password = "wrong" })).StatusCode);
        await JsonAsync(await eve.PostAsJsonAsync("/api/user/two-factor/setup", new { password = Password }));
        Assert.Equal(HttpStatusCode.BadRequest, (await eve.PostAsJsonAsync("/api/user/two-factor/enable", new { code = "abcdef" })).StatusCode);
        await _api.SignInAsync("eve", Password);   // still one step
    }

    [Fact]
    public async Task ARecoveryCode_ServesOnce_AndIsKeptAsADigest()
    {
        var eve = await MemberAsync();
        var (_, recovery) = await TurnOnAsync(eve);
        Assert.Equal(TwoFactor.RecoveryCodes, recovery.Distinct().Count());
        await DbAsync(async db =>
        {
            var kept = string.Join(";", await db.UserTokens.Select(t => t.Value).ToListAsync());
            Assert.All(recovery, c => Assert.DoesNotContain(c.Replace("-", ""), kept));
        });

        Assert.Equal(HttpStatusCode.OK, (await SecondAsync(eve, await TicketAsync(eve), recovery[0].ToLowerInvariant())).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await SecondAsync(eve, await TicketAsync(eve), recovery[0])).StatusCode);
        Assert.Equal(9, (await JsonAsync(await eve.GetAsync("/api/user/two-factor"))).GetProperty("recoveryCodesLeft").GetInt32());
    }

    [Fact]
    public async Task Codes_CannotBeGuessed_EvenFromManyAddresses()
    {
        var eve = await MemberAsync();
        var (secret, _) = await TurnOnAsync(eve);
        var ticket = await TicketAsync(eve);
        for (var i = 0; i < SignInThrottle.CodesFromStrangers - 1; i++   /* one was typed to turn it on */)
            Assert.Equal(HttpStatusCode.BadRequest, (await SecondAsync(From($"10.1.0.{i}"), ticket, "abcdef")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await SecondAsync(From("10.1.1.1"), ticket, CodeOf(secret))).StatusCode);
        // The owner, where they already typed a code.
        Assert.Equal(HttpStatusCode.OK, (await SecondAsync(eve, ticket, CodeOf(secret))).StatusCode);
    }

    [Fact]
    public async Task ATicket_IsWorthNothingInvented_OrOnceThePasswordChanged()
    {
        var eve = await MemberAsync();
        var (secret, _) = await TurnOnAsync(eve);
        var ticket = await TicketAsync(eve);
        Assert.Equal(HttpStatusCode.Unauthorized, (await SecondAsync(eve, "invented", CodeOf(secret))).StatusCode);
        (await eve.PutAsJsonAsync("/api/user/password", new { CurrentPassword = Password, NewPassword = "another-one-for-tests" })).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.Unauthorized, (await SecondAsync(eve, ticket, CodeOf(secret))).StatusCode);
    }

    [Fact]
    public async Task TurningItOff_AsksForACode_AndDeletesTheSecret()
    {
        var eve = await MemberAsync();
        var (secret, _) = await TurnOnAsync(eve);
        Assert.Equal(HttpStatusCode.BadRequest, (await eve.PostAsJsonAsync("/api/user/two-factor/disable", new { code = "abcdef" })).StatusCode);
        await JsonAsync(await eve.PostAsJsonAsync("/api/user/two-factor/disable", new { code = CodeOf(secret) }));
        await DbAsync(async db => Assert.False(await db.UserTokens.AnyAsync()));
        await _api.SignInAsync("eve", Password);
    }

    [Fact]
    public async Task AnAdministrator_GetsTheAdministrationOnlyWithASecondStep()
    {
        var admin = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        Assert.Equal(HttpStatusCode.Forbidden, (await admin.GetAsync("/api/admin/access-levels")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await admin.GetAsync("/api/user/profile")).StatusCode);
        Assert.True((await JsonAsync(await admin.GetAsync("/api/user/two-factor"))).GetProperty("required").GetBoolean());

        await TurnOnAsync(admin, AdminSeeder.DevelopmentPassword);
        Assert.Equal(HttpStatusCode.OK, (await admin.GetAsync("/api/admin/access-levels")).StatusCode);
        Assert.False((await JsonAsync(await admin.GetAsync("/api/user/two-factor"))).GetProperty("required").GetBoolean());
    }

    [Fact]
    public async Task AnAdministrator_TurnsItOffForWhoLostTheirPhone_NotForThemselvesNorForWhoIsAbove()
    {
        var eve = await MemberAsync();
        await TurnOnAsync(eve);
        var admin = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        await TurnOnAsync(admin, AdminSeeder.DevelopmentPassword);

        string eveId = "", adminId = "";
        await DbAsync(async db => (eveId, adminId) = ((await db.Users.SingleAsync(u => u.UserName == "eve")).Id, (await db.Users.SingleAsync(u => u.UserName == "admin")).Id));
        Assert.True((await JsonAsync(await admin.GetAsync($"/api/admin/users/{eveId}"))).GetProperty("twoFactorEnabled").GetBoolean());
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.DeleteAsync($"/api/admin/users/{adminId}/two-factor")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await admin.DeleteAsync($"/api/admin/users/{eveId}/two-factor")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await eve.GetAsync("/api/user/profile")).StatusCode);

        // Eve, now an administrator below the super administrators.
        await DbAsync(db => db.Users.Where(u => u.Id == eveId).ExecuteUpdateAsync(u => u.SetProperty(x => x.AccessLevelId, 5)));
        _api.Services.GetRequiredService<SessionCheck>().Forget(eveId);   // the level was changed behind its back
        eve = await _api.SignInAsync("eve", Password);
        await TurnOnAsync(eve);
        Assert.Equal(HttpStatusCode.OK, (await eve.GetAsync("/api/admin/access-levels")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await eve.DeleteAsync($"/api/admin/users/{adminId}/two-factor")).StatusCode);
    }

    [Fact]
    public async Task TheSetting_TurnsItOffForTheOnlyAdministratorLockedOut()
    {
        var admin = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        await TurnOnAsync(admin, AdminSeeder.DevelopmentPassword);
        using (var scope = _api.Services.CreateScope())
            await scope.ServiceProvider.GetRequiredService<TwoFactor>().ResetFromSettingsAsync("admin@noise2quite.local",
                scope.ServiceProvider.GetRequiredService<TokenService>(), Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance);
        Assert.Equal(HttpStatusCode.Unauthorized, (await admin.GetAsync("/api/user/profile")).StatusCode);
        await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
    }
}

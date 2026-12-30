using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Authentication.Google;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Data;

namespace Noise2Quite.Api.Tests;

/// <summary>The whole Google sign-in, with a false Google behind it.</summary>
public sealed class ExternalLoginTests : IDisposable
{
    private const string Mail = "someone@example.org";
    private readonly ApiFactory _api = new("Development",
        ("ExternalAuth:Google:ClientId", "id"), ("ExternalAuth:Google:ClientSecret", "secret"));

    public void Dispose() => _api.Dispose();

    private const string Secret = "the-secret-of-this-browser";
    private static readonly string Challenge = WebEncoders.Base64UrlEncode(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(Secret)));

    private HttpClient Browser(bool verified, string? mail = Mail)
    {
        var google = new FakeWeb(request => FakeWeb.Json(request.RequestUri!.AbsolutePath.Contains("token")
            ? """{"access_token":"t","token_type":"Bearer"}"""
            : $$"""{"sub":"g-1","name":"Someone",{{(mail is null ? "" : $"\"email\":\"{mail}\",")}}"email_verified":{{(verified ? "true" : "false")}}}"""));
        return _api
            .WithWebHostBuilder(b => b.ConfigureTestServices(s => s.PostConfigure<GoogleOptions>("Google",
                o => o.Backchannel = google.CreateClient("google"))))
            .CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false, BaseAddress = new Uri("https://localhost") });
    }

    /// <summary>What the frontend receives: "code" or the error.</summary>
    private static async Task<(string Key, string Value)> SignInAsync(HttpClient browser)
    {
        var toGoogle = await browser.GetAsync($"/api/auth/external/google?challenge={Challenge}");
        var state    = QueryHelpers.ParseQuery(toGoogle.Headers.Location!.Query)["state"];
        var back     = await browser.GetAsync($"/signin-google?code=c&state={Uri.EscapeDataString(state!)}");
        Assert.Equal("/api/auth/external/callback", back.Headers.Location!.OriginalString);
        return Result(await browser.GetAsync(back.Headers.Location));
    }

    private static (string, string) Result(HttpResponseMessage answer)
    {
        var url = answer.Headers.Location!.OriginalString;
        Assert.StartsWith("http://localhost:4200/#/auth/callback?", url);
        var pair = url[(url.IndexOf('?') + 1)..].Split('=');
        return (pair[0], pair[1]);
    }

    private async Task RegisterAsync(bool confirmed)
    {
        (await _api.CreateClient().PostAsJsonAsync("/api/auth/register",
            new { Email = Mail, Username = "local", Password = "a-first-secret" })).EnsureSuccessStatusCode();
        if (!confirmed) return;
        using var scope = _api.Services.CreateScope();
        await scope.ServiceProvider.GetRequiredService<AppDbContext>().Users
            .Where(u => u.UserName == "local").ExecuteUpdateAsync(u => u.SetProperty(x => x.EmailConfirmed, true));
    }

    private async Task<T> ReadAsync<T>(Func<AppDbContext, Task<T>> read)
    {
        using var scope = _api.Services.CreateScope();
        return await read(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task NewPerson_GetsAnAccount_ConfirmedOnlyIfGoogleVerifiedTheAddress(bool verified)
    {
        Assert.Equal("code", (await SignInAsync(Browser(verified))).Key);
        Assert.Equal(verified, await ReadAsync(db => db.Users.Where(u => u.Email == Mail).Select(u => u.EmailConfirmed).SingleAsync()));
    }

    [Theory]
    [InlineData(true, true, "code")]
    [InlineData(false, true, "error")]
    [InlineData(true, false, "error")]
    public async Task ExistingAccount_IsLinkedOnlyWhenBothSidesVerifiedTheAddress(bool google, bool local, string outcome)
    {
        await RegisterAsync(local);
        var (key, value) = await SignInAsync(Browser(google));
        Assert.Equal(outcome, key);
        if (key == "error") Assert.Equal("email_already_used", value);
        Assert.Equal(outcome == "code" ? 1 : 0, await ReadAsync(db => db.UserLogins.CountAsync()));
    }

    [Fact]
    public async Task CodeWorksOnce_EvenForSimultaneousRequests()
    {
        var browser = Browser(true);
        var (_, code) = await SignInAsync(browser);
        var answers = await Task.WhenAll(Enumerable.Range(0, 4)
            .Select(_ => browser.PostAsJsonAsync("/api/auth/exchange-code", new { Code = code, Verifier = Secret })));
        Assert.Single(answers, a => a.StatusCode == HttpStatusCode.OK);
        Assert.Equal(3, answers.Count(a => a.StatusCode == HttpStatusCode.Unauthorized));

        // The cookie of the provider is gone: the callback cannot be replayed.
        Assert.Equal(("error", "external_login_failed"), Result(await browser.GetAsync("/api/auth/external/callback")));
    }

    [Fact]
    public async Task SecondStep_IsAskedAfterGoogleToo()
    {
        var browser = Browser(true);
        await SignInAsync(browser);
        await ReadAsync(db => db.Users.Where(u => u.Email == Mail).ExecuteUpdateAsync(u => u.SetProperty(x => x.TwoFactorEnabled, true)));
        var (_, code) = await SignInAsync(browser);
        var answer = await (await browser.PostAsJsonAsync("/api/auth/exchange-code", new { Code = code, Verifier = Secret })).Content.ReadAsStringAsync();
        Assert.Contains("twoFactorTicket", answer);
        Assert.DoesNotContain("accessToken", answer);
    }

    [Fact]
    public async Task CodeOfSomebodyElse_OpensNothing()
    {
        var browser   = Browser(true);
        var (_, code) = await SignInAsync(browser);
        Assert.Equal(HttpStatusCode.Unauthorized,
            (await browser.PostAsJsonAsync("/api/auth/exchange-code", new { Code = code, Verifier = "another-browser" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await browser.PostAsJsonAsync("/api/auth/exchange-code", new { Code = code })).StatusCode);
        Assert.Equal(("error", "external_login_failed"), Result(await browser.GetAsync("/api/auth/external/google")));
        Assert.Equal(0, await ReadAsync(db => db.ExternalAuthCodes.CountAsync(c => c.Code == code)));   // not kept as it is
    }

    [Fact]
    public async Task WithoutAddress_NoAccountIsMade()
    {
        Assert.Equal(("error", "email_missing"), await SignInAsync(Browser(true, mail: null)));
        Assert.Equal(1, await ReadAsync(db => db.Users.CountAsync()));   // the administrator
    }

    [Theory]
    [InlineData("o'neil&co@example.org", "oneilco")]
    [InlineData("al@example.org", "Google_al")]
    public async Task AnyAddress_GivesAUsername(string mail, string username)
    {
        Assert.Equal("code", (await SignInAsync(Browser(true, mail))).Key);
        Assert.Equal(username, await ReadAsync(db => db.Users.Where(u => u.Email == mail).Select(u => u.UserName).SingleAsync()));
    }

    [Fact]
    public async Task OnlyTheProvidersThatWork_AreOffered()
        => Assert.Equal(["google"], (await _api.CreateClient().GetFromJsonAsync<string[]>("/api/auth/providers"))!);

    /// <summary>X, unlike the two others, gives the address only when its scope and its field are asked for.</summary>
    [Fact]
    public async Task X_IsAskedForTheAddress()
    {
        var asked = "";
        var x = new FakeWeb(request =>
        {
            if (request.RequestUri!.AbsolutePath.Contains("token")) return FakeWeb.Json("""{"access_token":"t","token_type":"bearer"}""");
            asked = Uri.UnescapeDataString(request.RequestUri.Query);
            return FakeWeb.Json("""{"data":{"id":"x-1","name":"Someone","username":"someone","confirmed_email":"MAIL"}}""".Replace("MAIL", Mail));
        });
        using var api = new ApiFactory("Development", ("ExternalAuth:Twitter:ClientId", "id"), ("ExternalAuth:Twitter:ClientSecret", "secret"));
        var browser = api.WithWebHostBuilder(b => b.ConfigureTestServices(s => s.PostConfigure<AspNet.Security.OAuth.Twitter.TwitterAuthenticationOptions>("Twitter",
                o => o.Backchannel = x.CreateClient("x"))))
            .CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false, BaseAddress = new Uri("https://localhost") });

        var toX   = (await browser.GetAsync($"/api/auth/external/twitter?challenge={Challenge}")).Headers.Location!;
        var query = QueryHelpers.ParseQuery(toX.Query);
        Assert.Contains("users.email", query["scope"].ToString());
        var back = await browser.GetAsync($"/signin-twitter?code=c&state={Uri.EscapeDataString(query["state"]!)}");
        Assert.Equal("code", Result(await browser.GetAsync(back.Headers.Location)).Item1);
        Assert.Contains("confirmed_email", asked);
        using var scope = api.Services.CreateScope();
        Assert.True(await scope.ServiceProvider.GetRequiredService<AppDbContext>().Users.AnyAsync(u => u.Email == Mail && !u.EmailConfirmed));
    }

    [Theory]
    [InlineData("facebook")]
    [InlineData("nobody")]
    public async Task ProviderWithoutSettings_LeadsBackToTheLogin(string provider)
        => Assert.Equal(("error", "provider_unavailable"), Result(await Browser(true).GetAsync($"/api/auth/external/{provider}")));

    [Fact]
    public async Task ForeignHostName_IsRefused()
    {
        var request = new HttpRequestMessage(HttpMethod.Get, "/health") { Headers = { Host = "evil.example" } };
        Assert.Equal(HttpStatusCode.BadRequest, (await _api.CreateClient().SendAsync(request)).StatusCode);
    }
}

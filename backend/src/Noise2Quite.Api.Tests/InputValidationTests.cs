using System.Net;
using System.Net.Http.Json;
using System.Text;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

/// <summary>What clients send is checked before any handler runs.</summary>
public class InputValidationTests(ApiFactory api) : IClassFixture<ApiFactory>
{
    private static async Task<string> RefusedAsync(HttpResponseMessage answer)
    {
        var body = await answer.Content.ReadAsStringAsync();
        Assert.True(answer.StatusCode == HttpStatusCode.BadRequest, $"{answer.StatusCode} {body}");
        return body;
    }

    [Fact]
    public async Task Registration_ChecksEveryField()
    {
        var body = await RefusedAsync(await api.CreateClient().PostAsJsonAsync("/api/auth/register",
            new { Email = "not-an-address", Username = "ab", Password = "elevenchars", DisplayName = new string('x', 129) }));
        Assert.Contains("Email", body);
        Assert.Contains("Username", body);
        Assert.Contains("DisplayName", body);
        Assert.Contains("Password", body);
    }

    [Theory]
    [InlineData("someone@example.org", "four-unrelated-words", "@")]
    [InlineData("christine", "Password1234", "too easy")]
    [InlineData("christine", "christine2026", "too easy")]
    public async Task Registration_RefusesTheNameOfAnother_AndWeakPasswords(string username, string password, string why)
    {
        using var own = new ApiFactory();
        var body = await RefusedAsync(await own.CreateClient().PostAsJsonAsync("/api/auth/register",
            new { Email = "c@example.com", Username = username, Password = password }));
        Assert.Contains(why, body);
    }

    [Theory]
    [InlineData("/api/user/profile", "PUT", """{"displayName":"LONG"}""")]
    [InlineData("/api/user/preferences", "PUT", """{"preferences":null}""")]
    [InlineData("/api/user/vnps", "POST", """{"vnpId":""}""")]
    [InlineData("/api/admin/access-levels", "POST", """{"name":"test","permissionIds":null}""")]
    [InlineData("/api/noise/snapshot", "POST", "{}")]
    [InlineData("/api/noise/receivers", "POST", """{"receivers":[{}]}""")]
    [InlineData("/api/noise/traffic", "POST", """{"traffic":[],"receivers":[]}""")]
    [InlineData("/api/noise/from-cert", "POST", "{}")]
    [InlineData("/api/points/noise/debug", "POST", "{}")]
    public async Task SignedInRoutes_CheckTheBody(string path, string method, string json)
    {
        var client = await api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        await RefusedAsync(await client.SendAsync(new HttpRequestMessage(new HttpMethod(method), path)
        {
            Content = new StringContent(json.Replace("LONG", new string('x', 129)), Encoding.UTF8, "application/json"),
        }));
    }

    [Fact]
    public async Task WhatAnAccountKeeps_IsSmallAndCounted()
    {
        using var own = new ApiFactory("Development", ("RateLimiting:Login", "1000"));   // the class already signs in ten times a minute
        var client = await own.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        Task<HttpResponseMessage> Keep(object preferences) => client.PutAsJsonAsync("/api/user/preferences", new { preferences });

        await RefusedAsync(await Keep(new[] { new { Key = (string?)null, JsonValue = (string?)null } }));
        await RefusedAsync(await Keep(new[] { new { Key = "a", JsonValue = new string('x', 16_001) } }));
        Assert.Equal(HttpStatusCode.NoContent, (await Keep(Enumerable.Range(0, 100).Select(i => new { Key = $"k{i}", JsonValue = "1" }))).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await Keep(new[] { new { Key = "k5", JsonValue = "2" } })).StatusCode);   // one of the hundred
        await RefusedAsync(await Keep(new[] { new { Key = "one-more", JsonValue = "1" } }));
        await RefusedAsync(await client.PostAsJsonAsync("/api/user/vnps", new { VnpId = "VNT101", DataJson = new string('x', 16_001) }));
        // A date of year one used to be an error of the server.
        await RefusedAsync(await client.GetAsync("/api/points/VNT101/history?to=0001-01-01T00:00:00Z"));
    }

    [Fact]
    public async Task Bodies_AreLimitedToOneMegabyte_ExceptMapLayers()
    {
        // The in-memory server has no such limit: this one is the real server.
        using var server = new ApiFactory();
        server.UseKestrel(0);
        var client = await server.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        // Wait for the server's go-ahead: it refuses from the size alone and closes the connection,
        // which broke the sending from time to time.
        client.DefaultRequestHeaders.ExpectContinue = true;

        Task<HttpResponseMessage> SendAsync(string path, int size)
            => client.PostAsync(path, new MultipartFormDataContent { { new ByteArrayContent(new byte[size]), "file", "a.json" } });

        Assert.Equal(HttpStatusCode.RequestEntityTooLarge,
            (await client.PostAsync("/api/user/vnps", new StringContent(new string(' ', 1_100_000), Encoding.UTF8, "application/json"))).StatusCode);
        Assert.Contains("layerType", await RefusedAsync(await SendAsync("/api/overlays/uploads", 4_900_000)));
    }
}

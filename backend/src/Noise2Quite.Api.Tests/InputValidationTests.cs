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
            new { Email = "not-an-address", Username = "ab", Password = "Abcdefg1", DisplayName = new string('x', 129) }));
        Assert.Contains("Email", body);
        Assert.Contains("Username", body);
        Assert.Contains("DisplayName", body);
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

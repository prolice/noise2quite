using System.Net;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

public class RateLimitTests
{
    private static async Task<HttpStatusCode> GetAsync(HttpClient client, string path, string peer, string? forwarded = null)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, path);
        request.Headers.Add(ApiFactory.PeerHeader, peer);
        if (forwarded is not null) request.Headers.Add("X-Forwarded-For", forwarded);
        return (await client.SendAsync(request)).StatusCode;
    }

    [Fact]
    public async Task GlobalLimit_CountsEachClient_AndSparesTheHealthCheck()
    {
        using var api = new ApiFactory("Development", ("RateLimiting:Global", "3"));
        var client    = api.CreateClient();

        for (var i = 0; i < 3; i++) Assert.Equal(HttpStatusCode.OK, await GetAsync(client, "/api/traffic/level", "203.0.113.1"));
        Assert.Equal(HttpStatusCode.TooManyRequests, await GetAsync(client, "/api/traffic/level", "203.0.113.1"));
        Assert.Equal(HttpStatusCode.OK, await GetAsync(client, "/api/traffic/level", "203.0.113.2"));
        Assert.Equal(HttpStatusCode.OK, await GetAsync(client, "/health", "203.0.113.1"));
    }

    [Fact]
    public async Task ExpensiveRoutes_HaveTheirOwnLimit()
    {
        using var api = new ApiFactory("Development", ("RateLimiting:Expensive", "2"));
        var client    = api.CreateClient();
        const string track = "/api/tracks/4ca123/interpolated";

        for (var i = 0; i < 2; i++) Assert.Equal(HttpStatusCode.NotFound, await GetAsync(client, track, "203.0.113.1"));
        Assert.Equal(HttpStatusCode.TooManyRequests, await GetAsync(client, track, "203.0.113.1"));
        Assert.Equal(HttpStatusCode.OK, await GetAsync(client, "/api/traffic/level", "203.0.113.1"));
    }

    [Fact]
    public async Task BehindATrustedProxy_TheClientIsTheLastForwardedAddress()
    {
        using var api = new ApiFactory("Development",
            ("RateLimiting:Global", "1"), ("ReverseProxy:TrustedNetworks:0", "10.0.0.0/8"));
        var client = api.CreateClient();

        Assert.Equal(HttpStatusCode.OK, await GetAsync(client, "/api/traffic/level", "10.0.0.1", "203.0.113.1:4711"));
        Assert.Equal(HttpStatusCode.OK, await GetAsync(client, "/api/traffic/level", "10.0.0.1", "203.0.113.2"));
        // An address invented by the client comes before the one added by the proxy.
        Assert.Equal(HttpStatusCode.TooManyRequests, await GetAsync(client, "/api/traffic/level", "10.0.0.1", "198.51.100.9, 203.0.113.1"));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("10.0.0.0/8")]
    public async Task FromAnyoneElse_TheForwardedAddressIsIgnored(string? trusted)
    {
        using var api = new ApiFactory("Development",
            trusted is null ? [("RateLimiting:Global", "1")] : [("RateLimiting:Global", "1"), ("ReverseProxy:TrustedNetworks:0", trusted)]);
        var client = api.CreateClient();

        Assert.Equal(HttpStatusCode.OK, await GetAsync(client, "/api/traffic/level", "203.0.113.1", "198.51.100.1"));
        Assert.Equal(HttpStatusCode.TooManyRequests, await GetAsync(client, "/api/traffic/level", "203.0.113.1", "198.51.100.2"));
    }

    [Theory]
    [InlineData("203.0.113.1", "203.0.113.1")]
    [InlineData("::ffff:203.0.113.1", "203.0.113.1")]
    [InlineData("2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64")]
    public void ClientKey_GroupsAnIpv6Network(string address, string key)
        => Assert.Equal(key, RateLimits.ClientKey(IPAddress.Parse(address)));
}

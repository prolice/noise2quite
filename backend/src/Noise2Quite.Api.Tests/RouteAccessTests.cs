using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Models.Auth;

namespace Noise2Quite.Api.Tests;

public class RouteAccessTests(ApiFactory api) : IClassFixture<ApiFactory>
{
    /// <summary>Every route open to visitors. A route added here is public on purpose.</summary>
    private static readonly string[] Public =
    [
        "GET /health",
        "GET /api/live", "GET /api/metar",
        "GET /api/history/days", "GET /api/history/tracks", "GET /api/history/route", "GET /api/history/flight/noise", "GET /api/history/noise", "GET /api/history/noise/at", "GET /api/history/density", "POST /api/history/place/report", "POST /api/history/place/flight", "GET /api/history/points/{id}/noise", "GET /api/history/points/{id}/levels", "GET /api/history/points/{id}/night", "GET /api/history/footprint",
        "GET /api/points", "GET /api/points/{id}", "GET /api/points/{id}/noise", "GET /api/points/{id}/history",
        "GET /api/points/{id}/indicators",
        "GET /api/points/noise", "GET /api/points/noise/live",
        "GET /api/traffic/delayed", "GET /api/traffic/smooth", "GET /api/traffic/delayed/smooth",
        "GET /api/traffic/stats", "GET /api/traffic/{icao24}/footprint-profile",
        "GET /api/traffic/revision", "GET /api/traffic/level",
        "GET /api/tracks", "GET /api/tracks/{icao24}", "GET /api/tracks/{icao24}/interpolated",
        "GET /api/tracks/{icao24}/interpolated/smooth", "GET /api/tracks/{icao24}/metadata",
        "GET /api/aircraft/{icao24}/photo", "GET /api/aircraft/noise/{aircraftType}",
        "GET /api/aircraft/{icao24}/enrich", "GET /api/aircraft/{icao24}/metadata",
        "GET /api/countries/{country}/flag", "GET /api/countries/{country}/flag-url",
        "GET /api/airports", "GET /api/airports/search", "GET /api/airports/active", "GET /api/airports/recorded", "GET /api/airports/{icao}",
        "GET /api/overlays/uploads", "GET /api/overlays/uploads/{id}/geojson", "GET /api/overlays/layer-types",
        "POST /api/auth/register", "POST /api/auth/login", "POST /api/auth/two-factor", "POST /api/auth/refresh", "POST /api/auth/revoke",
        "POST /api/auth/forgot-password", "POST /api/auth/reset-password", "POST /api/auth/exchange-code",
        "GET /api/auth/providers", "GET /api/auth/external/{provider}", "GET /api/auth/external/callback",
        "POST /api/measures/{icao}", "GET /api/measures/{icao}/campaign",   // check the key of the collectors themselves
    ];

    [Fact]
    public void OnlyTheListedRoutes_AreOpenToVisitors()
    {
        var open = api.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .Where(e => e.Metadata.GetMetadata<IAllowAnonymous>() is not null)
            .SelectMany(e => (e.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods ?? ["GET"])
                .Select(m => $"{m} /{e.RoutePattern.RawText!.Trim('/')}"));

        open.Should().BeEquivalentTo(Public);
    }

    [Theory]
    [InlineData("PUT",  "/api/traffic/level")]
    [InlineData("POST", "/api/points/noise/debug")]
    [InlineData("POST", "/api/noise/traffic")]
    [InlineData("GET",  "/api/debug/tracks/stats")]
    [InlineData("GET",  "/api/aircraft/4ca123/flightinfo")]
    [InlineData("GET",  "/api/user/profile")]
    [InlineData("GET",  "/api/admin/users")]
    [InlineData("GET",  "/api/points/admin")]
    public async Task Visitor_IsRefused(string method, string path)
    {
        var response = await api.CreateClient().SendAsync(
            new HttpRequestMessage(new HttpMethod(method), path) { Content = JsonContent.Create(new { }) });
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Theory]
    [InlineData("/health")]
    [InlineData("/api/points")]
    [InlineData("/api/airports/active")]
    [InlineData("/api/traffic/level")]
    [InlineData("/api/overlays/uploads")]
    [InlineData("/api/resources/images/Noise2Quite-logo.png")]
    public async Task Visitor_ReadsWhatTheMapNeeds(string path)
    {
        var response = await api.CreateClient().GetAsync(path);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Theory]
    [InlineData("POST", "/api/points/noise/debug")]
    [InlineData("GET",  "/api/debug/tracks/stats")]
    [InlineData("DELETE", "/api/points/admin/VNT104")]
    [InlineData("PUT",  "/api/admin/private-points")]
    public async Task Member_LacksThePermission(string method, string path)
    {
        var client   = await NewMemberAsync();
        var response = await client.SendAsync(
            new HttpRequestMessage(new HttpMethod(method), path) { Content = JsonContent.Create(new { }) });
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    /// <summary>The Sensors panel is offered to whoever may view the points, so its list has to open.</summary>
    [Fact]
    public async Task Member_ReadsTheListOfTheSensorsPanel()
    {
        var response = await (await NewMemberAsync()).GetAsync("/api/points/admin");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    private static int _members;

    private async Task<HttpClient> NewMemberAsync()
    {
        var client = api.CreateClient();
        // Its own address: sign-ups are limited per address.
        client.DefaultRequestHeaders.Add(ApiFactory.PeerHeader, $"10.0.0.{Interlocked.Increment(ref _members)}");
        var name   = $"member{Guid.NewGuid():N}"[..20];
        var answer = await client.PostAsJsonAsync("/api/auth/register",
            new { Email = $"{name}@example.com", Username = name, Password = "only-for-the-tests" });
        var token  = await answer.Content.ReadFromJsonAsync<TokenResponse>();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token!.AccessToken);
        return client;
    }
}

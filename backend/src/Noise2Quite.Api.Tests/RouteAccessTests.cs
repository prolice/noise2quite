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
        "GET /api/points", "GET /api/points/{id}", "GET /api/points/{id}/noise", "GET /api/points/{id}/history",
        "GET /api/points/noise", "GET /api/points/noise/live",
        "GET /api/traffic/delayed", "GET /api/traffic/smooth", "GET /api/traffic/delayed/smooth",
        "GET /api/traffic/stats", "GET /api/traffic/{icao24}/footprint-profile",
        "GET /api/traffic/revision", "GET /api/traffic/level",
        "GET /api/tracks", "GET /api/tracks/{icao24}", "GET /api/tracks/{icao24}/interpolated",
        "GET /api/tracks/{icao24}/interpolated/smooth", "GET /api/tracks/{icao24}/metadata",
        "GET /api/aircraft/{icao24}/photo", "GET /api/aircraft/noise/{aircraftType}",
        "GET /api/aircraft/{icao24}/enrich", "GET /api/aircraft/{icao24}/metadata",
        "GET /api/countries/{country}/flag", "GET /api/countries/{country}/flag-url",
        "GET /api/airports/search", "GET /api/airports/active", "GET /api/airports/{icao}",
        "GET /api/overlays/uploads", "GET /api/overlays/uploads/{id}/geojson", "GET /api/overlays/layer-types",
        "POST /api/auth/register", "POST /api/auth/login", "POST /api/auth/refresh", "POST /api/auth/revoke",
        "POST /api/auth/forgot-password", "POST /api/auth/reset-password", "POST /api/auth/exchange-code",
        "GET /api/auth/external/{provider}", "GET /api/auth/external/callback",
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
    [InlineData("PUT",  "/api/airports/active")]
    [InlineData("PUT",  "/api/traffic/level")]
    [InlineData("POST", "/api/points/noise/debug")]
    [InlineData("POST", "/api/noise/traffic")]
    [InlineData("GET",  "/api/debug/tracks/stats")]
    [InlineData("GET",  "/api/aircraft/db/status")]
    [InlineData("GET",  "/api/aircraft/4ca123/flightinfo")]
    [InlineData("GET",  "/api/wikidata/aircraft")]
    [InlineData("GET",  "/api/user/profile")]
    [InlineData("GET",  "/api/admin/users")]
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
    [InlineData("PUT",  "/api/airports/active")]
    [InlineData("POST", "/api/points/noise/debug")]
    [InlineData("GET",  "/api/debug/tracks/stats")]
    public async Task Member_LacksThePermission(string method, string path)
    {
        var client = api.CreateClient();
        var name   = $"member{Guid.NewGuid():N}"[..20];
        var answer = await client.PostAsJsonAsync("/api/auth/register",
            new { Email = $"{name}@example.com", Username = name, Password = "Passw0rdPassw0rd" });
        var token  = await answer.Content.ReadFromJsonAsync<TokenResponse>();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token!.AccessToken);

        var response = await client.SendAsync(
            new HttpRequestMessage(new HttpMethod(method), path) { Content = JsonContent.Create(new { }) });
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }
}

using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Noise2Quite.Api.Data;

namespace Noise2Quite.Api.Tests;

/// <summary>The headers of every answer, and what an error says.</summary>
public sealed class ErrorAnswerTests
{
    private const string Origin = "https://site.example";

    private static async Task<HttpResponseMessage> AskAsync(HttpClient client, HttpMethod method, string path, string? body = null)
    {
        var ask = new HttpRequestMessage(method, path);
        ask.Headers.Add("Origin", Origin);
        if (body is not null) ask.Content = new StringContent(body, Encoding.UTF8, "application/json");
        return await client.SendAsync(ask);
    }

    [Theory]
    [InlineData("Production", true)]
    [InlineData("Development", false)]
    public async Task EveryAnswer_CarriesTheSecurityHeaders(string environment, bool https)
    {
        using var api = new ApiFactory(environment, ("Cors:AllowedOrigins:0", Origin));
        var client = api.CreateClient();
        foreach (var path in new[] { "/health", "/api/user/profile", "/api/nowhere" })
        {
            var answer = await AskAsync(client, HttpMethod.Get, path);
            Assert.Equal("nosniff", Assert.Single(answer.Headers.GetValues("X-Content-Type-Options")));
            Assert.Equal("DENY", Assert.Single(answer.Headers.GetValues("X-Frame-Options")));
            Assert.Contains("default-src 'none'", Assert.Single(answer.Headers.GetValues("Content-Security-Policy")));
            Assert.Equal(https, answer.Headers.Contains("Strict-Transport-Security"));
        }
    }

    [Fact]
    public async Task Health_NamesTheVersion_ThatTheDeploymentWaitsFor()
    {
        using var api = new ApiFactory("Production");
        var answer = await api.CreateClient().GetAsync("/health");
        Assert.Equal("Healthy", await answer.Content.ReadAsStringAsync());
        Assert.Equal(Noise2Quite.Api.Services.AppVersion.Commit, Assert.Single(answer.Headers.GetValues("X-App-Version")));
        Assert.Equal("abc123", Noise2Quite.Api.Services.AppVersion.CommitOf("1.0.0+abc123"));
        Assert.Equal("unknown", Noise2Quite.Api.Services.AppVersion.CommitOf("1.0.0"));
    }

    [Theory]
    [InlineData("Production")]
    [InlineData("Development")]
    public async Task Failure_SaysNothingOfItsCause_AndReachesTheSite(string environment)
    {
        using var api = new ApiFactory(environment, ("Cors:AllowedOrigins:0", Origin));
        var client = api.CreateClient();
        using (var scope = api.Services.CreateScope())
            await scope.ServiceProvider.GetRequiredService<AppDbContext>().Database.ExecuteSqlRawAsync("DROP TABLE AspNetUsers");

        var answer = await AskAsync(client, HttpMethod.Post, "/api/auth/login", """{"emailOrUsername":"someone","password":"only-for-the-tests"}""");
        var text   = await answer.Content.ReadAsStringAsync();
        Assert.Equal(HttpStatusCode.InternalServerError, answer.StatusCode);
        Assert.Equal("application/problem+json", answer.Content.Headers.ContentType?.MediaType);
        Assert.Equal(500, JsonDocument.Parse(text).RootElement.GetProperty("status").GetInt32());
        Assert.True(JsonDocument.Parse(text).RootElement.TryGetProperty("traceId", out _));
        Assert.DoesNotContain("AspNetUsers", text);
        Assert.DoesNotContain("Exception", text);
        Assert.Equal(Origin, Assert.Single(answer.Headers.GetValues("Access-Control-Allow-Origin")));
        Assert.True(answer.Headers.Contains("X-Content-Type-Options"));
    }

    [Theory]
    [InlineData("Production")]
    [InlineData("Development")]
    public async Task UnreadableRequest_IsTheFaultOfItsSender(string environment)
    {
        using var api = new ApiFactory(environment);
        var answer = await AskAsync(api.CreateClient(), HttpMethod.Post, "/api/auth/login", "{ not json");
        Assert.Equal(HttpStatusCode.BadRequest, answer.StatusCode);
        Assert.Equal("application/problem+json", answer.Content.Headers.ContentType?.MediaType);
    }

    private sealed class Memory : ILoggerProvider, ILogger
    {
        public readonly System.Collections.Concurrent.ConcurrentQueue<string> Lines = new();
        public ILogger CreateLogger(string category) => this;
        public IDisposable? BeginScope<T>(T state) where T : notnull => null;
        public bool IsEnabled(LogLevel level) => true;
        public void Log<T>(LogLevel level, EventId id, T state, Exception? ex, Func<T, Exception?, string> text) => Lines.Enqueue(text(state, ex));
        public void Dispose() { }
    }

    [Fact]
    public async Task Logs_NameNobody()
    {
        var log = new Memory();
        using var api  = new ApiFactory();
        using var host = api.WithWebHostBuilder(b => b.ConfigureTestServices(s => s.AddSingleton<ILoggerProvider>(log)));
        var client = host.CreateClient();
        (await client.PostAsJsonAsync("/api/auth/register", new { Email = "jane.doe@example.org", Username = "janedoe", Password = "only-for-the-tests" })).EnsureSuccessStatusCode();
        (await client.PostAsJsonAsync("/api/auth/login", new { EmailOrUsername = "jane.doe@example.org", Password = "only-for-the-tests" })).EnsureSuccessStatusCode();
        Assert.Contains(log.Lines, l => l.Contains("registered"));
        Assert.DoesNotContain(log.Lines, l => l.Contains("jane", StringComparison.OrdinalIgnoreCase));
    }
}

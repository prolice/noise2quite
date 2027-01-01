using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Noise2Quite.Api.Models.Auth;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>The real application on its own empty database, without the OpenSky and METAR pollers.</summary>
public sealed class ApiFactory : WebApplicationFactory<Program>
{
    private readonly string _environment;
    private readonly (string Key, string Value)[] _settings;
    private readonly string _db = Path.Combine(Path.GetTempPath(), $"n2q-test-{Guid.NewGuid():N}.db");

    public ApiFactory() : this("Development") { }

    internal ApiFactory(string environment, params (string Key, string Value)[] settings)
        => (_environment, _settings) = (environment, settings);

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment(_environment);
        builder.UseSetting("ConnectionStrings:DefaultConnection", $"Data Source={_db}");
        builder.UseSetting("MIGRATE_ON_STARTUP", "true");
        builder.UseSetting("Jwt:SecretKey", "OnlyForTheTests_LongEnoughToBeAccepted!!");
        builder.UseSetting("TrackHistory:CosmosEndpoint", "");   // the settings of development name the database online: no test reads it
        foreach (var (key, value) in _settings) builder.UseSetting(key, value);

        builder.ConfigureServices(services =>
        {
            services.AddSingleton<IStartupFilter, PeerFilter>();
            services.AddHttpClient(nameof(GroundElevationService))   // no test asks the real one
                .ConfigurePrimaryHttpMessageHandler(() => new FakeWeb(_ => GroundTests.Tile(147.5)));
            services.AddHttpClient(nameof(AirportSurvey))            // nor OpenStreetMap
                .ConfigurePrimaryHttpMessageHandler(() => new FakeWeb(_ => FakeWeb.Json(AirportWizardTests.OpenStreetMap)));
            services.AddHttpClient(AirportSurvey.CoastClient)       // nor its coasts
                .ConfigurePrimaryHttpMessageHandler(() => new FakeWeb(_ => FakeWeb.Json(CoastTests.OpenStreetMap)));
            services.AddHttpClient(nameof(MetarService))             // nor the weather service: no bulletin
                .ConfigurePrimaryHttpMessageHandler(() => new FakeWeb(_ => FakeWeb.Json("[]")));
            foreach (var d in services.Where(IsPoller).ToList()) services.Remove(d);
        });
    }

    /// <summary>Header that gives the address of the caller, which the test server leaves empty.</summary>
    public const string PeerHeader = "X-Test-Peer";

    private sealed class PeerFilter : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Use((context, go) =>
            {
                context.Connection.RemoteIpAddress =
                    IPAddress.Parse(context.Request.Headers[PeerHeader].FirstOrDefault() ?? "127.0.0.1");
                return go(context);
            });
            next(app);
        };
    }

    private static bool IsPoller(ServiceDescriptor d)
        => d.ServiceType == typeof(IHostedService)
           && (d.ImplementationType?.Assembly ?? d.ImplementationFactory?.Method.DeclaringType?.Assembly)
              == typeof(Program).Assembly;

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (!disposing) return;
        SqliteConnection.ClearAllPools();
        foreach (var suffix in new[] { "", "-wal", "-shm" }) File.Delete(_db + suffix);
    }
}

internal static class ApiFactoryExtensions
{
    /// <summary>Client signed in with this account; fails when the login is refused.</summary>
    public static async Task<HttpClient> SignInAsync(this ApiFactory api, string user, string password)
    {
        var client = api.CreateClient();
        var answer = await client.PostAsJsonAsync("/api/auth/login", new { EmailOrUsername = user, Password = password });
        answer.EnsureSuccessStatusCode();
        var tokens = await answer.Content.ReadFromJsonAsync<TokenResponse>();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokens!.AccessToken);
        return client;
    }
}

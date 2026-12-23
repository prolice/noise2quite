using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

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
        foreach (var (key, value) in _settings) builder.UseSetting(key, value);

        builder.ConfigureServices(services =>
        {
            foreach (var d in services.Where(IsPoller).ToList()) services.Remove(d);
        });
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

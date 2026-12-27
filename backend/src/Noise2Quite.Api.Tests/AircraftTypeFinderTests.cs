using FluentAssertions;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

public sealed class AircraftTypeFinderTests : IDisposable
{
    private static readonly DateTime Now = new(2026, 12, 23, 18, 0, 0, DateTimeKind.Utc);

    private readonly AircraftRegistryService _registry = Registry();

    // The database lives as long as this connection.
    private readonly SqliteConnection _database = new("Data Source=:memory:");
    private readonly ServiceProvider  _services;

    public AircraftTypeFinderTests()
    {
        _database.Open();
        _services = new ServiceCollection().AddDbContext<AppDbContext>(o => o.UseSqlite(_database)).BuildServiceProvider();
        using var scope = _services.CreateScope();
        scope.ServiceProvider.GetRequiredService<AppDbContext>().Database.Migrate();
    }

    private static AircraftRegistryService Registry()
        => new(ResourcePathResolverTests.CreateResolver(), NullLogger<AircraftRegistryService>.Instance);

    private LearnedAircraftStore Store(AircraftRegistryService registry)
        => new(_services.GetRequiredService<IServiceScopeFactory>(), registry, NullLogger<LearnedAircraftStore>.Instance);

    // 440001 is a Diamond DV20 in the registry, 48e980 is missing from it and 4d0001 has no type there.
    private readonly FakeWeb _web = new(_ => FakeWeb.Json("""
        {"now":1798047600000,"ac":[{"hex":"440001","t":"A320","r":"OE-IDO"},{"hex":"48e980","t":"B38M","r":"SP-LYJ"},{"hex":"4d0001"}]}
        """));

    private AircraftTypeFinder Finder() => new(_registry,
        new(_web, Options.Create(new AdsbLolOptions()), NullLogger<AdsbLolService>.Instance), Store(_registry),
        NullLogger<AircraftTypeFinder>.Instance);

    private static AircraftState Flying(string address, double speed = 230, double altitude = 10_000, bool onGround = false)
        => new(address, null, null, 4.5, 50.9, altitude, speed, 0, onGround);

    [Fact]
    public async Task MissingAndReusedAddresses_AreAskedForTogether_Once()
    {
        var finder = Finder();
        AircraftState[] traffic = [Flying("440001"), Flying("48e980"), Flying("4d0001"), Flying("4ca24e"), Flying("48e97a", onGround: true)];
        await finder.FindAsync(traffic, Now);
        await finder.FindAsync(traffic, Now.AddSeconds(30));

        _web.Calls.Should().ContainSingle().Which.AbsolutePath.Should().Be("/v2/hex/440001,48e980,4d0001");
        _registry.Lookup("440001".ToUpperInvariant()).Should().BeEquivalentTo(new { Typecode = "A320", AircraftClass = "L2J", Registration = "OE-IDO", Country = "Austria" });
        _registry.Lookup("48e980")!.Typecode.Should().Be("B38M");
        _registry.Lookup("4ca24e")!.Typecode.Should().NotBeNull();
    }

    [Fact]
    public async Task ALightAircraft_ThatFliesLikeOne_KeepsItsRecord()
    {
        await Finder().FindAsync([Flying("440001", speed: 60, altitude: 900)], Now);
        _web.Calls.Should().BeEmpty();
        _registry.Lookup("440001")!.Typecode.Should().Be("DV20");
    }

    [Fact]
    public async Task RequestsStayFewEnough_ForTheBackupOfOpenSky()
    {
        var finder = Finder();
        for (var i = 0; i < 400; i++) await finder.FindAsync([Flying($"zz{i:0000}")], Now.AddSeconds(30 * i));
        _web.Calls.Should().HaveCount(AircraftTypeFinder.MaxRequestsPerDay);

        await finder.FindAsync([Flying("zz9999")], Now.AddDays(1));
        _web.Calls.Should().HaveCount(AircraftTypeFinder.MaxRequestsPerDay + 1);
    }

    [Fact]
    public async Task WhatWasLearned_IsKnownAgainAfterARestart_ForSixMonths()
    {
        AircraftState[] traffic = [Flying("440001"), Flying("48e980")];
        await Finder().FindAsync(traffic, Now);
        // Asked again later: the answer replaces the first one, it is not a second row.
        await Finder().FindAsync(traffic, Now.AddHours(7));

        using var restarted = Registry();
        restarted.Lookup("48e980").Should().BeNull();
        await Store(restarted).LoadAsync(Now.AddDays(30));
        restarted.Lookup("48e980").Should().BeEquivalentTo(new { Typecode = "B38M", AircraftClass = "L2J", Registration = "SP-LYJ" });
        restarted.Lookup("440001").Should().BeEquivalentTo(new { Typecode = "A320", Registration = "OE-IDO", Country = "Austria" });

        // The address may belong to another aircraft by then: it is asked again.
        using var later = Registry();
        await Store(later).LoadAsync(Now.AddHours(7) + LearnedAircraftStore.KeptFor + TimeSpan.FromDays(1));
        later.Lookup("48e980").Should().BeNull();
        using var scope = _services.CreateScope();
        scope.ServiceProvider.GetRequiredService<AppDbContext>().LearnedAircraft.Should().BeEmpty();
    }

    public void Dispose()
    {
        _registry.Dispose();
        _services.Dispose();
        _database.Dispose();
    }
}

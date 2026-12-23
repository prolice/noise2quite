using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

public sealed class AircraftTypeFinderTests : IDisposable
{
    private static readonly DateTime Now = new(2026, 12, 23, 18, 0, 0, DateTimeKind.Utc);

    private readonly AircraftRegistryService _registry =
        new(ResourcePathResolverTests.CreateResolver(), NullLogger<AircraftRegistryService>.Instance);

    // As answered on 2026-12-23. 4400f3 was a Saab 91 before, 48e979 is missing from the registry.
    private readonly FakeWeb _web = new(_ => FakeWeb.Json("""
        {"now":1798047600000,"ac":[{"hex":"4400f3","t":"A320","r":"OE-IDO"},{"hex":"48e979","t":"B38M","r":"SP-LYJ"},{"hex":"4d02bc"}]}
        """));

    private AircraftTypeFinder Finder() => new(_registry,
        new(_web, Options.Create(new AdsbLolOptions()), NullLogger<AdsbLolService>.Instance), NullLogger<AircraftTypeFinder>.Instance);

    private static AircraftState Flying(string address, double speed = 230, double altitude = 10_000, bool onGround = false)
        => new(address, null, null, 4.5, 50.9, altitude, speed, 0, onGround);

    [Fact]
    public async Task MissingAndReusedAddresses_AreAskedForTogether_Once()
    {
        var finder = Finder();
        AircraftState[] traffic = [Flying("4400f3"), Flying("48e979"), Flying("4d02bc"), Flying("4ca24e"), Flying("48e97a", onGround: true)];
        await finder.FindAsync(traffic, Now);
        await finder.FindAsync(traffic, Now.AddSeconds(30));

        _web.Calls.Should().ContainSingle().Which.AbsolutePath.Should().Be("/v2/hex/4400f3,48e979,4d02bc");
        _registry.Lookup("4400F3").Should().BeEquivalentTo(new { Typecode = "A320", AircraftClass = "L2J", Registration = "OE-IDO", Country = "Austria" });
        _registry.Lookup("48e979")!.Typecode.Should().Be("B38M");
        _registry.Lookup("4ca24e")!.Typecode.Should().NotBeNull();
    }

    [Fact]
    public async Task ALightAircraft_ThatFliesLikeOne_KeepsItsRecord()
    {
        await Finder().FindAsync([Flying("4400f3", speed: 60, altitude: 900)], Now);
        _web.Calls.Should().BeEmpty();
        _registry.Lookup("4400f3")!.Typecode.Should().Be("SB91");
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

    public void Dispose() => _registry.Dispose();
}

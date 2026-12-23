using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>Airport vehicles carry the transponders of aircraft: they must not be taken for one.</summary>
public class TrafficKindTests(ApiFactory api) : IClassFixture<ApiFactory>
{
    private AircraftRecord? Record(string address) => api.Services.GetRequiredService<AircraftRegistryService>().Lookup(address);

    [Theory]
    // Seen at Brussels. The first one is in the registry without any type.
    [InlineData("44813c", null, "BIRD394", true, TrafficKind.BirdControl)]
    [InlineData("4481c9", "C2", "BIRD326", true, TrafficKind.BirdControl)]
    [InlineData("448171", null, null, true, TrafficKind.FireVehicle)]
    // The transponder has moved to another vehicle since: the name sent now is right.
    [InlineData("448171", null, "BIRD395", true, TrafficKind.BirdControl)]
    [InlineData("448171", "C2", "MAIN12", true, TrafficKind.ServiceVehicle)]
    [InlineData("4481c9", "C1", "FIRE3", true, TrafficKind.FireVehicle)]
    [InlineData("448141", null, "SUPP23", true, TrafficKind.ServiceVehicle)]
    // In the block of airport vehicles, without any type in the registry.
    [InlineData("4481ae", null, "INSP381", true, TrafficKind.ServiceVehicle)]
    [InlineData("4481df", null, null, false, TrafficKind.ServiceVehicle)]
    [InlineData("4481ab", null, "BIRD7", true, TrafficKind.BirdControl)]
    [InlineData("448200", null, null, true, TrafficKind.Jet)]
    [InlineData("zzz000", null, "INSP381", true, TrafficKind.ServiceVehicle)]
    [InlineData("448160", null, null, true, TrafficKind.ServiceVehicle)]
    [InlineData("44c46d", null, null, true, TrafficKind.Beacon)]
    [InlineData("4ca24e", null, "RYR92VY", true, TrafficKind.Jet)]
    // The registry wins over a wrong setting of the transponder.
    [InlineData("4ca24e", "C2", "RYR92VY", false, TrafficKind.Jet)]
    // Not in the registry.
    [InlineData("zzz000", "C2", "V4", true, TrafficKind.ServiceVehicle)]
    [InlineData("zzz000", "C1", null, true, TrafficKind.FireVehicle)]
    [InlineData("zzz000", "A7", null, false, TrafficKind.Helicopter)]
    [InlineData("zzz000", null, "FIRE12", true, TrafficKind.FireVehicle)]
    [InlineData("zzz000", null, "FIRE12", false, TrafficKind.Jet)]   // fights fires from the air
    [InlineData("zzz000", null, "RYR12", true, TrafficKind.Jet)]
    [InlineData("zzz000", null, null, true, TrafficKind.Jet)]
    public void KindIsFound(string address, string? category, string? callsign, bool onGround, TrafficKind expected)
        => TrafficKindService.Classify(address, Record(address), category, callsign, onGround).Should().Be(expected);

    [Theory]
    [InlineData("L2J", "B738", TrafficKind.Jet)]
    [InlineData("L2T", "AT76", TrafficKind.Propeller)]
    [InlineData("H1T", "EC35", TrafficKind.Helicopter)]
    [InlineData(null, "GLID", TrafficKind.Glider)]
    [InlineData(null, "BALL", TrafficKind.Balloon)]
    public void AircraftGetThePictureOfTheirType(string? aircraftClass, string typecode, TrafficKind expected)
        => TrafficKindService.Classify("abc123", new("abc123", null, null, null, null, typecode, null, null, null, aircraftClass), null, null, false)
            .Should().Be(expected);

    [Theory]
    [InlineData(0, null)]
    [InlineData(1, null)]
    [InlineData(4, "A3")]
    [InlineData(8, "A7")]
    [InlineData(9, "B1")]
    [InlineData(16, "C1")]
    [InlineData(17, "C2")]
    public void OpenSkyCategoryIsTranslated(int number, string? expected)
    {
        var raw = JsonSerializer.Deserialize<List<object?>>(
            $"""["44813c","BIRD394","Belgium",1,1,4.5,50.9,null,true,6,299,null,null,null,null,false,0,{number}]""")!;
        AircraftState.TryParse(raw)!.Category.Should().Be(expected);
    }
}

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

    private double? Weight(AircraftRecord? record)
        => api.Services.GetRequiredService<NoiseDataService>().ForAircraft(record?.Typecode, record?.Model)?.MaxMtowTonnes;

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
    [InlineData("4ca24e", null, "RYR92VY", true, TrafficKind.NarrowBody)]
    // The registry wins over a wrong setting of the transponder.
    [InlineData("4ca24e", "C2", "RYR92VY", false, TrafficKind.NarrowBody)]
    // Not in the registry.
    [InlineData("zzz000", "C2", "V4", true, TrafficKind.ServiceVehicle)]
    [InlineData("zzz000", "C1", null, true, TrafficKind.FireVehicle)]
    [InlineData("zzz000", "A7", null, false, TrafficKind.Helicopter)]
    [InlineData("zzz000", null, "FIRE12", true, TrafficKind.FireVehicle)]
    [InlineData("zzz000", null, "FIRE12", false, TrafficKind.Jet)]   // fights fires from the air
    [InlineData("zzz000", null, "RYR12", true, TrafficKind.Jet)]
    [InlineData("zzz000", null, null, true, TrafficKind.Jet)]
    public void KindIsFound(string address, string? category, string? callsign, bool onGround, TrafficKind expected)
        => TrafficKindService.Classify(address, Record(address), Weight(Record(address)), category, callsign, onGround).Should().Be(expected);

    [Theory]
    [InlineData("L4J", "A388", TrafficKind.QuadJet)]
    [InlineData("L4J", "B744", TrafficKind.QuadJet)]
    [InlineData("L4J", "C17",  TrafficKind.QuadJet)]       // no certificate: four engines
    [InlineData("L2J", "B77W", TrafficKind.WideBody)]
    [InlineData("L3J", "MD11", TrafficKind.WideBody)]
    [InlineData("L2J", "B763", TrafficKind.WideBody)]
    [InlineData("L2J", "B752", TrafficKind.NarrowBody)]
    [InlineData("L2J", "B738", TrafficKind.NarrowBody)]
    [InlineData("L2J", "A20N", TrafficKind.NarrowBody)]
    [InlineData("L2J", "BCS1", TrafficKind.NarrowBody)]
    [InlineData("L2J", "B712", TrafficKind.NarrowBody)]
    [InlineData("L2J", "E190", TrafficKind.RegionalJet)]
    [InlineData("L2J", "E295", TrafficKind.RegionalJet)]   // 62 t
    [InlineData("L4J", "RJ85", TrafficKind.RegionalJet)]
    [InlineData("L2J", "CRJ2", TrafficKind.RegionalJet)]   // lighter than the next two
    [InlineData("L2J", "GL7T", TrafficKind.BusinessJet)]
    [InlineData("L2J", "GLEX", TrafficKind.BusinessJet)]
    [InlineData("L3J", "FA8X", TrafficKind.BusinessJet)]   // no certificate
    [InlineData("L1J", "SF50", TrafficKind.BusinessJet)]
    [InlineData(null,  "G550", TrafficKind.BusinessJet)]
    [InlineData("L1J", "F16",  TrafficKind.Fighter)]
    [InlineData("L2J", "EUFI", TrafficKind.Fighter)]
    [InlineData("L4T", "A400", TrafficKind.QuadPropeller)]
    [InlineData("L4T", "C130", TrafficKind.QuadPropeller)]
    [InlineData("L2T", "AT76", TrafficKind.LargePropeller)]
    [InlineData("L2T", "DH8D", TrafficKind.LargePropeller)]
    [InlineData("L2T", "BE20", TrafficKind.TwinPropeller)]
    [InlineData("L2T", "L410", TrafficKind.TwinPropeller)]
    [InlineData("L2P", "DA42", TrafficKind.TwinPropeller)]
    [InlineData("L1P", "C172", TrafficKind.LightPropeller)]
    [InlineData("L1T", "PC12", TrafficKind.LightPropeller)]
    [InlineData("H1T", "EC35", TrafficKind.Helicopter)]
    [InlineData(null, "GLID", TrafficKind.Glider)]
    [InlineData(null, "BALL", TrafficKind.Balloon)]
    public void AircraftGetThePictureOfTheirType(string? aircraftClass, string typecode, TrafficKind expected)
    {
        var record = new AircraftRecord("abc123", null, null, null, null, typecode, null, null, null, aircraftClass);
        TrafficKindService.Classify("abc123", record, Weight(record), null, null, false).Should().Be(expected);
    }

    /// <summary>The category of the transponder is a weight class: it serves when the type does not help.</summary>
    [Theory]
    [InlineData(null,  "A1", TrafficKind.LightPropeller)]
    [InlineData(null,  "A2", TrafficKind.BusinessJet)]
    [InlineData(null,  "A3", TrafficKind.NarrowBody)]
    [InlineData(null,  "A5", TrafficKind.WideBody)]
    [InlineData(null,  "A6", TrafficKind.Fighter)]
    [InlineData(null,  null, TrafficKind.Jet)]
    [InlineData("L2J", "A5", TrafficKind.WideBody)]
    [InlineData("L2T", "A3", TrafficKind.LargePropeller)]
    public void WithoutAKnownType_TheWeightClassDecides(string? aircraftClass, string? category, TrafficKind expected)
        => AircraftSize.Of(null, aircraftClass, null, category).Should().Be(expected);

    /// <summary>A weight sent by the transponder never beats the one of the certificate.</summary>
    [Theory]
    [InlineData(187, TrafficKind.WideBody)]
    [InlineData(79,  TrafficKind.NarrowBody)]
    [InlineData(20,  TrafficKind.BusinessJet)]
    public void AnUnlistedType_FollowsItsWeight(double mtow, TrafficKind expected)
        => AircraftSize.Of("ZZZZ", "L2J", mtow, "A1").Should().Be(expected);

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

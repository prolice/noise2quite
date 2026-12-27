using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>Aircraft under 10 t are not compared with the published routes.</summary>
public class AircraftWeightTests(ApiFactory api) : IClassFixture<ApiFactory>
{
    private bool IsLight(string type) => AircraftWeight.IsLight(type, api.Services.GetRequiredService<AircraftRegistryService>().ClassOf(type),
        api.Services.GetRequiredService<NoiseDataService>().ForAircraft(type, null)?.MaxMtowTonnes);

    [Theory]
    [InlineData("C510 PC24 E55P C56X LJ45 L410")]                       // weight of the certificate
    [InlineData("PC12 DA42 C172 BE20 B350 B190 SW4 DHC6 P180 PA34")]    // propellers, by their size
    [InlineData("LJ75 C25M C501 L39 TRIS")]                             // listed
    [InlineData("EC35 A139 R44 AS32 BK17")]                             // helicopters
    public void Light(string types) => Assert.All(types.Split(' '), t => Assert.True(IsLight(t), t));

    [Theory]
    [InlineData("B738 A20N B38M A21N AT76 E190 CL35 GLEX C680 LJ60 H25B E120")]
    [InlineData("AT46 AN24 C160 DC3 C130 A400 V22")]
    [InlineData("EUFI F16 WW24 FA20 GLF2 GA7C FA8X SU95")]
    [InlineData("H60 H47 NH90 EH10 S92 EC25")]
    public void NotLight(string types) => Assert.All(types.Split(' '), t => Assert.False(IsLight(t), t));

    [Fact]
    public void TheLimitIsStrict_AndAnUnknownAircraftIsNotLeftOut()
    {
        Assert.False(AircraftWeight.IsLight("ZZZZ", "L2T", 10));
        Assert.True(AircraftWeight.IsLight("ZZZZ", "L2J", 9.99));
        Assert.False(AircraftWeight.IsLight(null, null, null));
        Assert.False(AircraftWeight.IsLight("ZZZZ", null, null));
        Assert.True(AircraftWeight.IsLight(null, "L1P", null));
    }
}

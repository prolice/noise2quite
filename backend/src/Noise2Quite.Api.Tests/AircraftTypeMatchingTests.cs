using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
using Xunit;

namespace Noise2Quite.Api.Tests;

/// <summary>An aircraft gets the certified levels of its own type, or none.</summary>
public class AircraftTypeMatchingTests
{
    private static readonly NoiseDataService Noise =
        new(NullLogger<NoiseDataService>.Instance, new ResourcePathResolver(new Env()));

    [Theory]
    // Energy means computed from noise_raw.csv outside the application.
    [InlineData("B738", 93.8)]
    [InlineData("A320", 93.0)]
    [InlineData("A20N", 86.4)]
    [InlineData("A21N", 88.0)]
    [InlineData("A319", 92.2)]
    [InlineData("A321", 96.1)]
    [InlineData("B38M", 88.1)]
    [InlineData("A359", 91.0)]
    [InlineData("E190", 92.1)]
    [InlineData("AT76", 82.6)]
    [InlineData("A388", 94.6)]
    public void Designator_GivesTheLevelsOfItsType(string designator, double lateral)
        => Assert.Equal(lateral, Noise.ForAircraft(designator, null)!.AvgSidelineEpndb, 0.11);

    [Fact]
    public void EveryListedDesignator_HasCertifiedLevels()
        => Assert.Empty(CertifiedTypes.Designators.Where(d => Noise.ForAircraft(d, null) is null));

    [Theory]
    [InlineData("C172", null)]
    [InlineData("C172", "172S")]
    [InlineData("P28A", "PA-28-140")]
    [InlineData(null, "560")]            // too short to be sure
    [InlineData(null, "737-8AS")]        // close to 737-8, but a 737-800
    [InlineData(null, "BA")]
    [InlineData(null, null)]
    public void TypeWithoutCertificate_IsNotReplacedByALookalike(string? designator, string? model)
        => Assert.Null(Noise.ForAircraft(designator, model));

    [Theory]
    [InlineData("A320-214")]
    [InlineData("Airbus A320 214")]
    [InlineData("AIRBUS A320-214")]
    public void Model_IsUsedWhenTheDesignatorIsMissing(string model)
        => Assert.Equal("A320-214", Noise.ForAircraft(null, model)!.MatchedType);

    [Fact]
    public void Lookup_RefusesAnUnknownName()
    {
        Assert.Null(Noise.Lookup("BA"));
        Assert.Null(Noise.Lookup("BEL4KT"));
        Assert.Equal("737-800", Noise.Lookup("737 800")!.MatchedType);
        Assert.Equal("A20N", Noise.Lookup("a20n")!.MatchedType);
    }

    [Fact]
    public void MissingClass_IsTakenFromTheSameTypecode()
    {
        CsvAircraftRecord Record(string id, string? type, string? icaoClass) =>
            new(id, null, null, null, null, type, null, null, null, icaoClass);
        var db = new[] { Record("a", "C172", "L1P"), Record("b", "C172", null), Record("c", null, null) }
            .ToDictionary(r => r.Icao24);

        AircraftCsvMetadataService.CompleteClasses(db);

        Assert.Equal("L1P", db["b"].AircraftClass);
        Assert.Null(db["c"].AircraftClass);
    }

    [Fact]
    public void GliderWithoutClass_IsLight()
        => Assert.Same(FallbackNoiseReference.Light, FallbackNoiseReference.For(null, "GLID"));

    private sealed class Env : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = "Test";
        public string ApplicationName { get; set; } = "Test";
        public string ContentRootPath { get; set; } = AppContext.BaseDirectory;
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }
}

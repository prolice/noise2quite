using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>The registry is read without shifting its columns.</summary>
public class AircraftRegistryTests(ApiFactory api) : IClassFixture<ApiFactory>
{
    private AircraftCsvMetadataService Registry => api.Services.GetRequiredService<AircraftCsvMetadataService>();

    [Theory]
    [InlineData("'a',1,,'','x, y','z'", "'a'|1||''|'x, y'|'z'")]
    [InlineData("'O'Hare, Inc','b'", "'O'Hare, Inc'|'b'")]
    [InlineData("a,b,", "a|b|")]
    public void CommasAndQuotesInsideAValueDoNotShiftTheColumns(string line, string fields)
        => string.Join('|', AircraftCsvMetadataService.SplitLine(line)).Should().Be(fields);

    [Fact]
    public void AircraftWithACommaInItsRecordHasTheRightType()
    {
        Registry.Lookup("074047").Should().BeEquivalentTo(new { Typecode = "A20N", Registration = "S7-PTI", OperatorName = "Air Seychelles" });
        Registry.Lookup("0c4152")!.Typecode.Should().Be("GLF4");
        Registry.Lookup("icao24").Should().BeNull("it is the header");
    }
}

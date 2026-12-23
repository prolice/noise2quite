using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>The registry is the only source for the type, the maker and the airline of an aircraft.</summary>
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

    [Fact]
    public async Task CardHasTheMakerTheAirlineAndTheLevels()
    {
        var card = await api.CreateClient().GetFromJsonAsync<AircraftTypeResponse>("/api/aircraft/4ca24e/enrich");
        card!.TypeSource.Should().Be("registry");
        card.NoiseData.Should().NotBeNull();
        card.Metadata.Should().BeEquivalentTo(new
        {
            Typecode = "B738", ManufacturerName = "The Boeing Company", Registration = "EI-DCX",
            OperatorIcao = "RYR", OperatorName = "Ryanair Designated Activity Company", AircraftClass = "L2J",
        });
    }

    [Fact]
    public async Task PhotoGivesTheTypeOnlyWhenTheRegistryDoesNot()
    {
        var client = api.CreateClient();
        (await client.GetFromJsonAsync<AircraftTypeResponse>("/api/aircraft/4ca24e/enrich?typeHint=A388"))!.TypeSource.Should().Be("registry");
        (await client.GetFromJsonAsync<AircraftTypeResponse>("/api/aircraft/fffffe/enrich?typeHint=A388"))!.TypeSource.Should().Be("photo");
        (await client.GetFromJsonAsync<AircraftTypeResponse>("/api/aircraft/fffffe/enrich"))!.TypeSource.Should().Be("none");
    }
}

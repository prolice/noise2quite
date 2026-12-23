using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>The registry is the only source for the type, the maker and the airline of an aircraft.</summary>
public class AircraftRegistryTests(ApiFactory api) : IClassFixture<ApiFactory>
{
    private AircraftRegistryService Registry => api.Services.GetRequiredService<AircraftRegistryService>();

    [Fact]
    public void AircraftWithACommaInItsRecordHasTheRightType()
    {
        Registry.Lookup("074047").Should().BeEquivalentTo(new { Typecode = "A20N", Registration = "S7-PTI", OperatorName = "Air Seychelles" });
        Registry.Lookup("0c4152")!.Typecode.Should().Be("GLF4");
        Registry.Lookup("icao24").Should().BeNull("it is the header of the source");
    }

    [Theory]
    [InlineData("4CA24E ", "B738")]
    [InlineData("4ca24", null)]
    [InlineData("zzz000", null)]
    [InlineData("", null)]
    [InlineData(null, null)]
    public void AddressIsReadInAnyCaseAndUnknownOnesGiveNothing(string? address, string? type)
        => (Registry.Lookup(address)?.Typecode).Should().Be(type);

    [Fact]
    public void AircraftCanBeAskedAtTheSameTime()
    {
        var addresses = Enumerable.Range(0, 400).Select(i => $"4ca{i:x3}").ToList();
        var found     = addresses.AsParallel().WithDegreeOfParallelism(8).Select(Registry.Lookup).OfType<AircraftRecord>().ToList();
        found.Should().HaveCount(37);
        found.Select(r => r.Icao24).Should().BeSubsetOf(addresses).And.OnlyHaveUniqueItems();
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

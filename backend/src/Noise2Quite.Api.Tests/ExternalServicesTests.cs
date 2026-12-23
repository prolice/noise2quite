using System.Net;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>The websites we depend on are asked as little as possible.</summary>
public class ExternalServicesTests(ApiFactory api) : IClassFixture<ApiFactory>
{
    [Theory]
    [InlineData(nameof(WikidataAircraftService), 30)]
    [InlineData(nameof(MetarService), 15)]
    [InlineData(nameof(PlanespottersService), 10)]
    [InlineData(nameof(CountryFlagService), 10)]
    public void ServicesUseTheirOwnTimeout(string client, int seconds)
        => api.Services.GetRequiredService<IHttpClientFactory>().CreateClient(client)
              .Timeout.Should().Be(TimeSpan.FromSeconds(seconds));

    [Fact]
    public void PhotosAndFlagsAreKeptBetweenRequests()
    {
        using var a = api.Services.CreateScope();
        using var b = api.Services.CreateScope();
        a.ServiceProvider.GetRequiredService<PlanespottersService>()
            .Should().BeSameAs(b.ServiceProvider.GetRequiredService<PlanespottersService>());
        a.ServiceProvider.GetRequiredService<CountryFlagService>()
            .Should().BeSameAs(b.ServiceProvider.GetRequiredService<CountryFlagService>());
    }

    [Fact]
    public async Task PhotoIsAskedOnce_AlsoWhenThereIsNone()
    {
        var web     = new FakeWeb(_ => FakeWeb.Json("""{"photos":[]}"""));
        var service = new PlanespottersService(web, NullLogger<PlanespottersService>.Instance);
        await service.GetPhotoAsync("4ca24e");
        await service.GetPhotoAsync("4CA24E");
        web.Calls.Should().ContainSingle();
    }

    [Fact]
    public async Task WikidataFailureIsNotRetriedAtOnce()
    {
        var web     = new FakeWeb(_ => new(HttpStatusCode.ServiceUnavailable));
        var service = new WikidataAircraftService(web, NullLogger<WikidataAircraftService>.Instance);
        (await service.GetByIcaoDesignatorAsync("B738")).Should().BeNull();
        (await service.GetByIataCodeAsync("738")).Should().BeNull();
        (await service.GetByLabelAsync("Boeing 737-800")).Should().BeNull();
        web.Calls.Should().ContainSingle();
    }

    [Theory]
    [InlineData("/api/aircraft/not-an-address/photo")]
    [InlineData("/api/aircraft/4ca24/enrich")]
    public async Task WrongAircraftAddressIsRefused(string url)
        => (await api.CreateClient().GetAsync(url)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
}

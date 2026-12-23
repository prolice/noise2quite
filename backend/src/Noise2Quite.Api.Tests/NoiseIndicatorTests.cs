using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

public class NoiseIndicatorTests(ApiFactory api) : IClassFixture<ApiFactory>
{
    private static readonly ActiveAirport Charleroi = new();

    /// <summary>Hours from midnight local time (winter: UTC+1), at a level that depends on the local hour.</summary>
    private static IEnumerable<NoiseHourTotal> Hours(int count, Func<int, double> level, DateTime? localMidnightUtc = null)
        => Enumerable.Range(0, count).Select(h => new NoiseHourTotal(
            (localMidnightUtc ?? new DateTime(2025, 12, 31, 23, 0, 0, DateTimeKind.Utc)).AddHours(h),
            level(h % 24) is var dB and > 0 ? 3600 * Math.Pow(10, dB / 10) : 0, 3600));

    private static NoiseIndicators Of(IEnumerable<NoiseHourTotal> hours) => NoiseIndicatorService.Compute("P", Charleroi, hours);

    [Fact]
    public void AConstantLevel_GivesAnLden6Point4Higher()
    {
        // 10·log((12 + 4·10^0.5 + 8·10) / 24) = 6.4
        var result = Of(Hours(24, _ => 60));
        result.Lden_dB.Should().Be(66.4);
        result.Day.Should().Be(new NoisePeriodLevel(60, 12));
        result.Evening.Should().Be(new NoisePeriodLevel(60, 4));
        result.Night.Should().Be(new NoisePeriodLevel(60, 8));
        result.Partial.Should().BeTrue();
    }

    [Theory]
    [InlineData(7, 18, 57.0)]      // 60 dB for 12 h out of 24
    [InlineData(19, 22, 57.2)]     // 4 h, + 5 dB
    [InlineData(23, 23, 56.2)]     // 1 h of the 8 of the night, + 10 dB
    [InlineData(6, 6, 56.2)]
    public void EachPeriodHasItsLocalHoursAndItsPenalty(int first, int last, double lden)
        => Of(Hours(24, h => h >= first && h <= last ? 60 : 0)).Lden_dB.Should().Be(lden);

    [Fact]
    public void SummerTime_IsFollowed()
    {
        // 5:00 UTC is 7:00 in summer: day. In winter it is 6:00: night.
        NoiseHourTotal[] At(int month) => [new(new DateTime(2026, month, 10, 5, 0, 0, DateTimeKind.Utc), 1, 3600)];
        Of(At(7)).Day.HoursRecorded.Should().Be(1);
        Of(At(1)).Night.HoursRecorded.Should().Be(1);
    }

    [Fact]
    public void TimeWithoutData_IsNotSilence()
    {
        // One hour of data in each period says as much as the whole of it.
        Of(Hours(24, _ => 60).Where((_, h) => h is 2 or 12 or 20)).Lden_dB.Should().Be(66.4);
        // Nothing is known of the evening yet.
        Of(Hours(24, _ => 60).Where((_, h) => h is < 19 or > 22)).Lden_dB.Should().BeNull();
    }

    [Fact]
    public void SilenceHasNoLevel_AndAYearIsNotPartial()
    {
        var result = Of(Hours(24 * 365, _ => 0));
        result.Lden_dB.Should().BeNull();
        result.Partial.Should().BeFalse();
        result.DaysRecorded.Should().Be(365);
    }

    [Theory]
    [InlineData("EBCI", 70.0, "A'")]
    [InlineData("EBCI", 69.9, "B'")]
    [InlineData("EBLG", 66.0, "B'")]
    [InlineData("EBLG", 61.0, "C'")]
    [InlineData("EBCI", 56.0, "D'")]
    [InlineData("EBCI", 55.9, "")]
    [InlineData("EBCI", null, null)]
    [InlineData("LFPG", 70.0, null)]
    public void ZonesAreThoseOfTheWalloonLaw(string airport, double? lden, string? zone)
        => NoiseIndicatorService.WalloonZone(airport, lden).Should().Be(zone);

    [NoiseArchiveTests.TablesFact]
    public async Task TheApplication_UsesTheStorageItIsGiven()
    {
        await using var api = new ApiFactory("Development", ("NoiseArchive:ConnectionString", NoiseArchiveTests.TablesFactAttribute.Tables!));
        var id = api.Services.GetRequiredService<PointsDataService>().GetAllRaw().First(p => p.Enabled).Id;
        var answer = await api.CreateClient().GetFromJsonAsync<NoiseIndicators>($"/api/points/{id}/indicators");
        answer!.Durable.Should().BeTrue();
    }

    [Fact]
    public async Task TheRouteAnswers_WithoutStorage()
    {
        var client = api.CreateClient();
        var points = await client.GetFromJsonAsync<System.Text.Json.JsonElement>("/api/points");
        var id     = points.GetProperty("features")[0].GetProperty("properties").GetProperty("id").GetString();

        var answer = await client.GetFromJsonAsync<NoiseIndicators>($"/api/points/{id}/indicators");
        answer!.Durable.Should().BeFalse();
        answer.Lden_dB.Should().BeNull();
        (await client.GetAsync("/api/points/nobody/indicators")).StatusCode.Should().Be(HttpStatusCode.NotFound);
    }
}

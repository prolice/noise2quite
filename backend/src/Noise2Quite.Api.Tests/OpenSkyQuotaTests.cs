using System.Net;
using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>OpenSky counts the positions and the details of a flight apart.</summary>
public class OpenSkyQuotaTests
{
    private readonly FakeOpenSky             _openSky = new();
    private readonly OpenSkyService          _states;
    private readonly OpenSkyFlightInfoService _flights;

    public OpenSkyQuotaTests()
    {
        var opts = Options.Create(new OpenSkyOptions { ApiBaseUrl = "http://opensky.test/api" });
        _states  = new(_openSky, opts, NullLogger<OpenSkyService>.Instance);
        _flights = new(_openSky.CreateClient(""), _states, opts, NullLogger<OpenSkyFlightInfoService>.Instance);
    }

    [Fact]
    public async Task FlightDetails_DoNotChangeTheCreditsOfThePositions()
    {
        _states.StatesQuota.Remaining.Should().Be(-1);

        await _states.GetStatesAsync(50, 4, 51, 5);
        await _flights.GetFlightRouteAsync("abc123", "TST1");

        _states.StatesQuota.Remaining.Should().Be(3965);
        _states.FlightsQuota.Remaining.Should().Be(3670);
        _states.DailyCredits.Should().Be(400);   // no account here
    }

    [Fact]
    public async Task NoCreditsForFlightDetails_DoesNotStopTheTraffic()
    {
        _openSky.FlightsRefused = true;
        await _flights.GetFlightRouteAsync("abc123", "TST1");

        _states.FlightsQuota.IsLimited.Should().BeTrue();
        _states.FlightsQuota.Remaining.Should().Be(0);
        _states.StatesQuota.IsLimited.Should().BeFalse();
        var traffic = await _states.GetStatesAsync(50, 4, 51, 5).WaitAsync(TimeSpan.FromSeconds(5));
        traffic.Should().NotBeNull();
    }

    private sealed class FakeOpenSky : HttpMessageHandler, IHttpClientFactory
    {
        public bool FlightsRefused { get; set; }

        public HttpClient CreateClient(string name) => new(this, disposeHandler: false);

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var flights  = request.RequestUri!.AbsolutePath.Contains("/flights/");
            var refused  = flights && FlightsRefused;
            var response = new HttpResponseMessage(refused ? HttpStatusCode.TooManyRequests : HttpStatusCode.OK)
            {
                Content = new StringContent(flights ? "[]" : """{"time":1,"states":[]}""", System.Text.Encoding.UTF8, "application/json"),
            };
            if (refused) response.Headers.Add("X-Rate-Limit-Retry-After-Seconds", "3600");
            else         response.Headers.Add("X-Rate-Limit-Remaining", flights ? "3670" : "3965");
            return Task.FromResult(response);
        }
    }
}

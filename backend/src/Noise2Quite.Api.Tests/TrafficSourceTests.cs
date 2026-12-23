using System.Net;
using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>Where the positions come from, and what happens when a source stops answering.</summary>
public class TrafficSourceTests
{
    private const string AdsbLolAnswer = """
        {"now":1798025828000,"ac":[
          {"hex":"4CA24E","flight":"RYR92VY ","category":"A3","lat":50.5,"lon":4.5,"alt_baro":3000,"alt_geom":3300,"gs":200,"track":83,"baro_rate":-600,"seen_pos":8},
          {"hex":"44d1a2","flight":"JAF59G ","category":"A3","lat":50.46,"lon":4.45,"alt_baro":"ground","gs":0,"true_heading":245},
          {"hex":"44aaaa","category":"C2","lat":50.46,"lon":4.45,"alt_baro":"ground"},
          {"hex":"~2b0001","lat":50.5,"lon":4.5,"alt_baro":2000},
          {"hex":"4d2222","lat":51.2,"lon":4.5,"alt_baro":9000},
          {"hex":"4d3333"}]}
        """;

    private Func<HttpRequestMessage, HttpResponseMessage> _states  = _ => WithCredits("""{"time":1,"states":[]}""", 3965);
    private Func<HttpRequestMessage, HttpResponseMessage> _flights = _ => WithCredits("[]", 3670);
    private Func<HttpRequestMessage, HttpResponseMessage> _token   = _ => FakeWeb.Json("""{"access_token":"t","expires_in":1800}""");
    private Func<HttpRequestMessage, HttpResponseMessage> _adsbLol = _ => FakeWeb.Json(AdsbLolAnswer);

    private readonly FakeWeb _web;
    private OpenSkyService   _openSky = null!;
    private AdsbLolService   _backup  = null!;

    public TrafficSourceTests() => _web = new FakeWeb(r =>
        r.RequestUri!.Host == "api.adsb.lol" ? _adsbLol(r)
        : r.RequestUri.AbsolutePath.Contains("/flights/") ? _flights(r)
        : r.RequestUri.AbsolutePath.Contains("/states/") ? _states(r) : _token(r));

    private TrafficSourceService Source(bool account = false, bool backup = true)
    {
        _openSky = new(_web, Options.Create(new OpenSkyOptions
        {
            ApiBaseUrl = "http://opensky.test/api", TokenUrl = "http://opensky.test/token",
            ClientId = account ? "id" : "", ClientSecret = account ? "secret" : "",
        }), NullLogger<OpenSkyService>.Instance);
        _backup = new(_web, Options.Create(new AdsbLolOptions { Enabled = backup }), NullLogger<AdsbLolService>.Instance);
        return new(_openSky, _backup, NullLogger<TrafficSourceService>.Instance);
    }

    private static Task<IReadOnlyList<AircraftState>?> Poll(TrafficSourceService s) => s.GetStatesAsync(50, 4, 51, 5);
    private int Calls(string what) => _web.Calls.Count(u => u.ToString().Contains(what));

    private static HttpResponseMessage WithCredits(string body, int left)
    {
        var response = FakeWeb.Json(body);
        response.Headers.Add("X-Rate-Limit-Remaining", left.ToString());
        return response;
    }

    private static HttpResponseMessage Refused(string header, int seconds)
    {
        var response = new HttpResponseMessage(HttpStatusCode.TooManyRequests);
        response.Headers.Add(header, seconds.ToString());
        return response;
    }

    private static HttpResponseMessage OpenSkyRefuses(HttpRequestMessage _) => Refused("X-Rate-Limit-Retry-After-Seconds", 3600);

    // ── OpenSky ───────────────────────────────────────────────────────────────

    [Fact]
    public async Task FlightDetailsAndPositionsAreCountedApart()
    {
        var source  = Source();
        var flights = new OpenSkyFlightInfoService(_openSky, null!, NullLogger<OpenSkyFlightInfoService>.Instance);
        await Poll(source);
        await flights.GetFlightRouteAsync("abc123", "TST1");
        (_openSky.StatesQuota.Remaining, _openSky.FlightsQuota.Remaining, _openSky.DailyCredits).Should().Be((3965, 3670, 400));

        _flights = OpenSkyRefuses;
        await flights.GetFlightRouteAsync("abc124", "TST2");
        await flights.GetFlightRouteAsync("abc125", "TST3").WaitAsync(TimeSpan.FromSeconds(5));   // answers at once
        Calls("/flights/").Should().Be(2);
        (await Poll(source)).Should().NotBeNull();
        source.LastPoll!.Source.Should().Be("OpenSky");
    }

    [Fact]
    public async Task RefusedAccountIsNotReplacedByAnonymousRequests()
    {
        _token = _ => new(HttpStatusCode.Unauthorized);
        var source = Source(account: true);
        await Poll(source);
        Calls("/states/").Should().Be(0);
        source.LastPoll!.Source.Should().Be("adsb.lol");
    }

    [Fact]
    public async Task RevokedTokenIsRenewed()
    {
        Source(account: true);
        _states = _ => new(HttpStatusCode.Unauthorized);
        (await _openSky.GetStatesAsync(50, 4, 51, 5)).Should().BeNull();
        _states = _ => WithCredits("""{"time":1,"states":[]}""", 3964);
        (await _openSky.GetStatesAsync(50, 4, 51, 5)).Should().NotBeNull();
        Calls("/token").Should().Be(2);
    }

    // ── Backup ────────────────────────────────────────────────────────────────

    [Fact]
    public async Task BackupIsNotAskedWhileOpenSkyAnswers()
    {
        await Poll(Source());
        Calls("adsb.lol").Should().Be(0);
    }

    [Fact]
    public async Task BackupTakesOver_AndOpenSkyIsLeftAlone()
    {
        _states = _ => new(HttpStatusCode.BadGateway);
        var source = Source();
        (await Poll(source)).Should().HaveCount(3);
        await Poll(source);
        (Calls("/states/"), Calls("adsb.lol"), source.TotalPollCount).Should().Be((1, 2, 2L));

        _adsbLol = _ => new(HttpStatusCode.BadGateway);
        _states  = _ => WithCredits("""{"time":1,"states":[]}""", 3900);
        (await Poll(source)).Should().NotBeNull("OpenSky is tried again when the backup fails");
        source.LastPoll!.Source.Should().Be("OpenSky");
    }

    [Fact]
    public async Task TrafficIsUnavailableOnlyWhenBothRefuse()
    {
        _states = OpenSkyRefuses;
        var source = Source();
        await Poll(source);
        source.UnavailableUntilUtc.Should().BeNull();

        _adsbLol = _ => Refused("Retry-After", 600);
        (await Poll(source)).Should().BeNull();
        source.UnavailableUntilUtc.Should().BeCloseTo(DateTimeOffset.UtcNow.AddSeconds(600), TimeSpan.FromSeconds(10));
        Calls("/states/").Should().Be(1);
    }

    [Fact]
    public async Task BackupCanBeTurnedOff()
    {
        _states = OpenSkyRefuses;
        var source = Source(backup: false);
        (await Poll(source)).Should().BeNull();
        source.UnavailableUntilUtc.Should().NotBeNull();
        Calls("adsb.lol").Should().Be(0);
    }

    [Fact]
    public void PauseGrowsUpToTenMinutes()
        => new[] { 1, 2, 3, 6, 50 }.Select(n => TrafficSourceService.Pause(n).TotalSeconds).Should().Equal(30, 60, 120, 600, 600);

    [Fact]
    public async Task BackupGivesTheSameUnitsAsOpenSky()
    {
        Source();
        var aircraft = (await _backup.GetStatesAsync(50, 4, 51, 5))!;
        aircraft.Select(a => a.Icao24).Should().Equal("4ca24e", "44d1a2", "44aaaa");   // no false address, inside the box
        aircraft.Select(a => a.Category).Should().Equal("A3", "A3", "C2");

        var flying = aircraft[0];
        flying.Callsign.Should().Be("RYR92VY");
        flying.BaroAltitude.Should().BeApproximately(914.4, 0.1);
        flying.GeoAltitude.Should().BeApproximately(1005.8, 0.1);
        flying.Velocity.Should().BeApproximately(102.9, 0.1);
        flying.VerticalRate.Should().BeApproximately(-3.05, 0.01);
        flying.PositionTimeUtc.Should().Be(DateTimeOffset.FromUnixTimeSeconds(1798025820).UtcDateTime);

        (aircraft[1].OnGround, aircraft[1].BaroAltitude, aircraft[1].TrueTrack).Should().Be((true, null, 245));
        _web.Calls[^1].ToString().Should().Be("https://api.adsb.lol/v2/point/50.5000/4.5000/36");
    }
}

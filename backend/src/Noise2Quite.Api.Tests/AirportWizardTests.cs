using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Endpoints;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

/// <summary>An administrator adds an airport without touching the code.</summary>
public sealed class AirportWizardTests : IDisposable
{
    /// <summary>One runway in two pieces, the second without a name as before a displaced threshold, drawn from its north-east end; a helicopter strip; a taxiway, a terminal and two stands, one too far.</summary>
    internal const string OpenStreetMap = """
        {"elements":[
        {"type":"way","id":1,"nodes":[3,2],"tags":{"aeroway":"runway","ref":"04R/22L","width":"60"}},
        {"type":"way","id":2,"nodes":[2,1],"tags":{"aeroway":"runway","runway":"displaced_threshold"}},
        {"type":"way","id":3,"nodes":[4,5],"tags":{"aeroway":"runway"}},
        {"type":"way","id":4,"nodes":[2,6,7],"tags":{"aeroway":"taxiway"}},
        {"type":"way","id":5,"nodes":[8,9],"tags":{"aeroway":"terminal"}},
        {"type":"node","id":10,"lat":50.6385,"lon":5.4530,"tags":{"aeroway":"parking_position","ref":"A1"}},
        {"type":"node","id":11,"lat":50.6600,"lon":5.4900,"tags":{"aeroway":"parking_position","ref":"Z9"}},
        {"type":"node","id":1,"lat":50.6300,"lon":5.4250},{"type":"node","id":2,"lat":50.6374,"lon":5.4432},{"type":"node","id":3,"lat":50.6480,"lon":5.4600},
        {"type":"node","id":4,"lat":50.6350,"lon":5.4300},{"type":"node","id":5,"lat":50.6350,"lon":5.4450},
        {"type":"node","id":6,"lat":50.6374,"lon":5.4500},{"type":"node","id":7,"lat":50.6374,"lon":5.4600},
        {"type":"node","id":8,"lat":50.6390,"lon":5.4530},{"type":"node","id":9,"lat":50.6391,"lon":5.4540},
        {"type":"node","id":10,"lat":50.6385,"lon":5.4530}]}
        """;

    private readonly ApiFactory _api = new("Development", ("TrackHistory:CosmosEndpoint", ""));   // not the real archive
    public void Dispose() => _api.Dispose();

    [Fact]
    public void TheGround_IsReadInOpenStreetMap()
    {
        var read = AirportSurvey.Read(OpenStreetMap, 50.6374, 5.4432)!;
        read.Runways.Select(r => r.Id).Should().Equal("04R/22L");
        var main = read.Runways[0];
        main.LengthM.Should().BeInRange(3100, 3250);
        main.WidthM.Should().Be(60);
        // Its first end is where "04R" starts, though it was drawn the other way.
        main.Ends[0].Should().Be(new RunwayEnd("04R", 50.63, 5.425, main.Ends[0].Bearing));
        main.Ends[0].Bearing.Should().BeInRange(48, 52);
        main.Ends[1].Bearing.Should().BeApproximately(main.Ends[0].Bearing + 180, 0.01);
        (read.Taxiways, read.Stands).Should().Be((1, 1));

        using var json = JsonDocument.Parse(read.Map);
        var map = new GroundMap(json.RootElement);
        map.Runways.Select(r => (r.Name, r.Other)).Should().Contain(("04R", "22L"));
        var stand = map.StandOf("4ca123", airliner: true)!.Value;
        map.Exits.Should().ContainSingle();
        map.Route(map.Exits[0], stand).Should().HaveCountGreaterThan(2);
    }

    [Fact]
    public void WithoutAnyName_TheRunwayIsNamedAfterItsDirection()
        => AirportSurvey.Read(OpenStreetMap.Replace(",\"ref\":\"04R/22L\"", ""), 50.6374, 5.4432)!.Runways.Select(r => r.Id).Should().Contain("09/27");

    [Fact]
    public void WithoutARunway_ThereIsNoMap() => AirportSurvey.Read("""{"elements":[]}""", 50, 4).Should().BeNull();

    [Fact]
    public async Task AnAirport_IsProposed_Prepared_Opened_ThenClosedAndDeleted()
    {
        var admin   = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        var visitor = _api.CreateClient();

        var proposal = (await admin.GetFromJsonAsync<AirportProposal>("/api/admin/airports/eblg/proposal"))!;
        proposal.Known.Should().BeTrue();
        proposal.Sheet.Should().BeEquivalentTo(new { Icao = "EBLG", Iata = "LGG", Timezone = "Europe/Brussels", Open = false });
        proposal.Sheet.Error().Should().BeNull();

        async Task<AirportState> Save(AirportSheet sheet)
        {
            var answer = await admin.PutAsJsonAsync($"/api/admin/airports/{sheet.Icao}", sheet);
            answer.StatusCode.Should().Be(HttpStatusCode.OK, await answer.Content.ReadAsStringAsync());
            return (await answer.Content.ReadFromJsonAsync<AirportState>())!;
        }
        var draft = await Save(proposal.Sheet);
        (draft.Shipped, draft.Default, draft.Stations, draft.Stands, draft.LastDay).Should().Be((false, false, 17, null, null), "the stations of Liège come with the site");
        (await visitor.GetFromJsonAsync<List<ActiveAirportDto>>("/api/airports"))!.Should().ContainSingle();
        (await admin.GetAsync("/api/admin/airports/EBLG/proposal")).StatusCode.Should().Be(HttpStatusCode.Conflict);

        var ground = await admin.PostAsync("/api/admin/airports/EBLG/ground", null);
        ground.StatusCode.Should().Be(HttpStatusCode.OK);
        var runways = (await ground.Content.ReadFromJsonAsync<SurveyAnswer>())!.Runways;
        (await Save(proposal.Sheet with { Runways = runways })).Should().BeEquivalentTo(new { Stands = 1, GroundOnline = true });

        var station = new { id = "L1", name = "Grâce-Hollogne", lat = 50.65, lon = 5.47, enabled = true, isPublic = true };
        (await admin.PostAsJsonAsync("/api/points/admin/?airport=EBLG", station)).StatusCode.Should().Be(HttpStatusCode.Created);
        (await Save(proposal.Sheet with { Runways = runways, Open = true })).Knows.Forecast.Should().BeTrue();
        var open = (await visitor.GetFromJsonAsync<List<ActiveAirportDto>>("/api/airports"))!.Single(a => a.Icao == "EBLG");
        (open.Stations!.Count, open.Runways!.Count).Should().Be((18, 1));
        (await visitor.GetStringAsync("/api/points")).Should().NotContain("Grâce-Hollogne");

        (await admin.DeleteAsync("/api/admin/airports/EBLG")).StatusCode.Should().Be(HttpStatusCode.BadRequest);   // open
        await Save(proposal.Sheet);
        (await admin.DeleteAsync("/api/admin/airports/EBLG")).StatusCode.Should().Be(HttpStatusCode.BadRequest);   // has stations
        foreach (var id in Enumerable.Range(201, 17).Select(n => $"VNT{n}").Append("L1"))
            (await admin.DeleteAsync($"/api/points/admin/{id}?airport=EBLG")).IsSuccessStatusCode.Should().BeTrue(id);
        (await admin.DeleteAsync("/api/admin/airports/EBLG")).StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await admin.GetFromJsonAsync<List<AirportState>>("/api/admin/airports"))!.Select(a => a.Sheet.Icao).Should().BeEquivalentTo("EBCI", "LFMN");   // those shipped
    }

    /// <summary>The choice of the night is in the sheet. The agent reads it on the site, with the ground and the stations.</summary>
    [Fact]
    public async Task TheAgent_RecordsTheAirportsChosen_AndNoOther()
    {
        var admin    = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        var services = _api.Services;
        var files    = services.GetRequiredService<ResourcePathResolver>();
        async Task<(IReadOnlyList<ActiveAirport> Recorded, Airports Airports, PointsDataService Points)> Agent()
        {
            var airports = new Airports(NullLogger<Airports>.Instance, files);
            var points   = new PointsDataService(NullLogger<PointsDataService>.Instance, services.GetRequiredService<IOptions<TrafficPollerOptions>>(), files, airports);
            return (await RecordedAirports.ReadAsync(_api.CreateClient(), "http://localhost", airports, points, 40, default), airports, points);
        }
        (await Agent()).Recorded.Select(a => a.Icao).Should().Equal("EBCI");

        var sheet = (await admin.GetFromJsonAsync<AirportProposal>("/api/admin/airports/EBLG/proposal"))!.Sheet;
        sheet.Nightly.Should().BeFalse("it is asked, never assumed");
        (await admin.PutAsJsonAsync("/api/admin/airports/EBLG", sheet)).EnsureSuccessStatusCode();
        (await admin.PostAsync("/api/admin/airports/EBLG/ground", null)).EnsureSuccessStatusCode();
        (await admin.PostAsJsonAsync("/api/points/admin/?airport=EBLG", new { id = "LGG1", name = "Grâce", lat = 50.65, lon = 5.47, enabled = true, isPublic = true })).EnsureSuccessStatusCode();
        (await Agent()).Recorded.Should().ContainSingle();

        (await admin.PutAsJsonAsync("/api/admin/airports/EBLG", sheet with { Nightly = true })).EnsureSuccessStatusCode();
        var (recorded, known, stations) = await Agent();
        recorded.Select(a => a.Icao).Should().Equal("EBCI", "EBLG");
        known.GroundOf("EBLG").Should().NotBeNull();
        var site = services.GetRequiredService<Airports>();
        foreach (var airport in recorded)
        {
            IEnumerable<string> Series(Airports from, PointsDataService points)
            {
                using (from.Use(airport)) return points.VisibleTo(null).Where(p => p.Enabled).Select(p => points.SeriesOf(airport.Icao, p)).ToList();
            }
            Series(known, stations).Should().NotBeEmpty().And.BeEquivalentTo(Series(site, services.GetRequiredService<PointsDataService>()));
        }

        // Charleroi can be left out too.
        (await admin.PutAsJsonAsync("/api/admin/airports/EBCI", site.Default.Sheet with { Nightly = false })).EnsureSuccessStatusCode();
        (await Agent()).Recorded.Select(a => a.Icao).Should().Equal("EBLG");
    }

    [Fact]
    public async Task WrongSheets_AreRefused_AndTheFirstAirportStays()
    {
        var admin = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        var good  = _api.Services.GetRequiredService<Airports>().Default.Sheet;
        good.Error().Should().BeNull();
        foreach (var bad in new[] { good with { Name = " " }, good with { Timezone = "Mars/Phobos" }, good with { Lat = 91 }, good with { ElevationM = double.MaxValue }, good with { RadiusKm = 5 },
                     good with { Open = false }, good with { Icao = "EBLG" }, good with { Runways = [good.Runways[0] with { Ends = [good.Runways[0].Ends[0]] }] } })
            (await admin.PutAsJsonAsync("/api/admin/airports/EBCI", bad)).StatusCode.Should().Be(HttpStatusCode.BadRequest, bad.ToString());
        (await admin.DeleteAsync("/api/admin/airports/EBCI")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await admin.PostAsync("/api/admin/airports/ZZZZ/ground", null)).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await admin.GetFromJsonAsync<AirportProposal>("/api/admin/airports/ZZZZ/proposal"))!.Known.Should().BeFalse();

        (await admin.PutAsJsonAsync("/api/admin/airports/EBCI", good with { Name = "Charleroi Airport" })).StatusCode.Should().Be(HttpStatusCode.OK);
        _api.Services.GetRequiredService<Airports>().Default.Name.Should().Be("Charleroi Airport");
    }
}

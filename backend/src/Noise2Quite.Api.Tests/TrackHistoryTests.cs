using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Noise2Quite.Api.Endpoints;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Tests;

/// <summary>How a trace is cut into passages, and how the API gives the past days back.</summary>
public class TrackHistoryTests
{
    private const double Lat = 50.4592, Lon = 4.4525, ElevationM = 187;

    /// <summary>A flight along the parallel of the airport, one point every 10 s, from and to these distances (km).</summary>
    private static IEnumerable<TracePoint> Fly(double utc, double fromKm, double toKm, int fromFt, int toFt, int count = 60)
        => Enumerable.Range(0, count).Select(i => i / (count - 1.0)).Select((x, i) => new TracePoint(
            utc + i * 10, Lat, Lon + (fromKm + (toKm - fromKm) * x) / 70.9, (int)(fromFt + (toFt - fromFt) * x), null, 180.5, 90, null));

    private static List<FlightTrack> Find(params IEnumerable<TracePoint>[] flights)
        => PassageFinder.Find(new AircraftTrace("4ca24e", "B738", "EI-ABC", flights.SelectMany(f => f).ToList()),
            "EBCI", Lat, Lon, ElevationM, new TrackArea());

    [Fact]
    public void ArrivalAndDeparture_OfTheSameAircraft_AreTwoTracks()
        => Find(Fly(1000, -60, -1, 9000, 900), Fly(4000, 1, 60, 1200, 12000))
            .Select(t => t.Kind).Should().Equal(TrackKind.Arrival, TrackKind.Departure);

    [Fact]
    public void AircraftPassingHigh_IsNotKept() => Find(Fly(1000, -60, 60, 30000, 30000)).Should().BeEmpty();

    [Fact]
    public void LowAircraft_FarFromTheAirport_IsNotKept() => Find(Fly(1000, 32, 60, 2000, 2000)).Should().BeEmpty();

    [Theory]
    [InlineData(10_900, 1)]
    [InlineData(11_100, 0)]
    public void Overflight_IsKept_UpTo11000Feet(int altitudeFt, int tracks)
        => Find(Fly(1000, -60, 60, altitudeFt, altitudeFt))
            .Count(t => t.Kind == TrackKind.Overflight).Should().Be(tracks);

    [Fact]
    public void Track_IsCutAroundTheAirport()
    {
        var track = Find(Fly(1000, -80, -1, 9000, 900)).Single();
        TrackPoints.Read(track.Points, track.StartUtc)[0].Lon.Should().BeApproximately(Lon - 40 / 70.9, 0.03);
    }

    [Fact]
    public void Points_AreReadBackAsWritten()
    {
        TracePoint[] points =
        [
            new(1_798_000_000.5, 50.123456, 4.654321, 3025, null, 180.5, 359.9, -700),
            new(1_798_000_003.25, 50.2, -4.7, null, 3300, null, null, null),
        ];
        TrackPoints.Read(TrackPoints.Write(points), 1_798_000_000).Should().Equal(points);
    }

    [Fact]
    public void SpeedsInTheAir_AreReadInATrace_Kept_AndStillThereAcrossMidnight()
    {
        using var json = System.Text.Json.JsonDocument.Parse("""
            {"timestamp": 1000, "t": "A320", "trace": [
              [0.0,  50.46, 4.46, 2000, 180.0, 90.0, 0, 1200, {"tas": 191, "mach": 0.284}, "adsb_icao", 2100, 1200, 184, 0.1],
              [4.0,  50.46, 4.47, 2100, 181.0, 90.0, 0, 1200, null, "adsb_icao", 2200, 1200, 185, 0.1],
              [12.0, 50.46, 4.48, 2200, 182.0, 90.0, 0, 1200, null, "adsb_icao", 2300, 1200, 186, 0.1],
              [16.0, 50.46, 4.49, 2300, 183.0, 90.0, 0, 1200, null, "adsb_icao", 2400, 1200, null, null]]}
            """);
        var trace = TraceFile.Read("4ca24e", json.RootElement);
        var track = PassageFinder.Find(trace, "EBCI", Lat, Lon, ElevationM, new TrackArea()).Single();
        TrackPoints.Read(track.Points, track.StartUtc, track.Air).Should().Equal(trace.Points);
        TrackPoints.Read(track.Points, track.StartUtc)[0].IndicatedKt.Should().BeNull();
        Noise2Quite.Api.Endpoints.HistoryEndpoints.AirSpeeds(track).Should().BeEquivalentTo(
            new double?[][] { [0, 184, 191, 0.284], [12, 186, null, null] }, o => o.WithStrictOrdering());

        var without = Find(Fly(1100, 1, 60, 1200, 12000)).Single();
        without.Air.Should().BeNull();
        var joined = track.JoinedWith(without);
        var points = TrackPoints.Read(joined.Points, joined.StartUtc, joined.Air);
        (points[0].TrueKt, points[1].IndicatedKt, points[^1].IndicatedKt).Should().Be((191, 185, null));
    }

    [Fact]
    public void Simplify_KeepsTheTurns_AndDropsTheStraightPoints()
    {
        var turn = Fly(0, 0, 10, 0, 0).Concat(Enumerable.Range(1, 50).Select(i =>
            new TracePoint(600 + i, Lat + i * 0.001, Lon + 10 / 70.9, 0, null, null, null, null))).ToList();
        TrackPoints.Simplify(turn, 15).Should().HaveCount(3);
    }

    // ── Read by the API ───────────────────────────────────────────────────────

    [Fact]
    public void ADayStartsAtOne_WhereTheClocksGoForwardAtMidnight()
    {
        // Cairo, 25 April 2026: 00:00 does not exist. It used to throw, and the list of days with it.
        var (from, to) = TrackHistoryService.PeriodOf(new ActiveAirport { Timezone = "Africa/Cairo" }, new DateOnly(2026, 4, 24));
        Assert.Equal(new DateTimeOffset(2026, 4, 23, 22, 0, 0, TimeSpan.Zero).ToUnixTimeSeconds(), from);
        Assert.Equal(23 * 3600, to - from);
    }

    private static readonly TimeZoneInfo Brussels = TimeZoneInfo.FindSystemTimeZoneById("Europe/Brussels");
    private static readonly DateOnly Today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(DateTimeOffset.UtcNow, Brussels).DateTime);

    /// <summary>Midnight at the airport, this many days ago.</summary>
    private static long Midnight(int daysAgo) => new DateTimeOffset(
        TimeZoneInfo.ConvertTimeToUtc(Today.AddDays(-daysAgo).ToDateTime(TimeOnly.MinValue), Brussels)).ToUnixTimeSeconds();

    private static long Utc(DateOnly day) => new DateTimeOffset(day.ToDateTime(TimeOnly.MinValue), TimeSpan.Zero).ToUnixTimeSeconds();

    /// <summary>The API on a folder holding these flights, saved by UTC day like the agent does.</summary>
    private sealed class History : IDisposable
    {
        private readonly string _folder = Path.Combine(Path.GetTempPath(), $"n2q-history-{Guid.NewGuid():N}");
        public ApiFactory Api { get; }

        public History(IEnumerable<TracePoint>[] flights, Func<DateOnly, bool>? saved = null, int emptyHour = -1, string? callsign = null, string? type = null, params (string Key, string Value)[] settings)
        {
            var points = flights.SelectMany(f => f).OrderBy(p => p.Utc).ToList();
            for (var back = 0; back <= 64; back++)
            {
                var day = Today.AddDays(-back);
                if (saved?.Invoke(day) == false) continue;
                var tracks = Find(points.Where(p => p.Utc >= Utc(day) && p.Utc < Utc(day) + 86400));
                tracks.ForEach(t => (t.Callsign, t.AircraftType) = (callsign, type ?? t.AircraftType));
                new FolderTrackStore(_folder).SaveAsync(new TrackDay("EBCI", day, "test",
                    Enumerable.Range(0, 24).Select(h => h == emptyHour ? 0 : 360).ToList(),
                    [new WeatherReport(day.ToDateTime(new TimeOnly(12, 20), DateTimeKind.Utc), "EBCI Q1018")], tracks, Missing: 21), default).Wait();
            }
            Api = new ApiFactory("Development", [("TrackHistory:Folder", _folder), ("TrackHistory:CosmosEndpoint", ""), .. settings]);
        }

        public void Dispose() { Api.Dispose(); Directory.Delete(_folder, recursive: true); }
    }

    private static string Tracks(long from, long to) => $"/api/history/tracks?from={from}&to={to}";

    /// <summary>The daily route check: a past day is judged once, kept, and read as it was judged until an administrator asks again.</summary>
    [Fact]
    public async Task RouteCheckOfADay_IsKept_AndStaysAsJudged()
    {
        var noon = Midnight(1) + 43200;
        using var history = new History([Fly(noon, -39, -1, 9000, 900)]);
        var admin = await history.Api.SignInAsync("admin", "Admin123!");
        async Task<JsonElement> Get(string path) => await admin.GetFromJsonAsync<JsonElement>(path);
        async Task<JsonElement> Day() => (await Get("/api/admin/nights/route-check")).GetProperty("days").EnumerateArray().First();
        string yesterday = $"{Today.AddDays(-1):yyyy-MM-dd}", period = $"/api/history/route-check?from={Midnight(1)}&to={Midnight(0)}";
        object Routes(double offset) => new
        {
            fixes = Array.Empty<object>(),
            procedures = new[] { new { id = "TEST 1A", kind = "APP", runway = "06", via = Array.Empty<string>(), path = new[] { new[] { Lat + offset, Lon - 0.4 }, new[] { Lat + offset, Lon } } } },
        };

        // Without routes nothing is judged.
        (await Get("/api/admin/nights/route-check")).GetProperty("routesLoaded").GetBoolean().Should().BeFalse();
        (await admin.PostAsJsonAsync("/api/admin/nights/route-check", new { from = yesterday, to = yesterday })).StatusCode.Should().Be(HttpStatusCode.NotFound);

        (await admin.PutAsJsonAsync("/api/airports/EBCI/procedures", Routes(0))).EnsureSuccessStatusCode();
        var before = await Day();
        (before.GetProperty("date").GetString(), before.GetProperty("saved").GetBoolean(), before.GetProperty("stored").GetBoolean()).Should().Be((yesterday, true, false));
        (await Get(period)).GetProperty("stored").ValueKind.Should().Be(JsonValueKind.Null);

        var asked = await (await admin.PostAsJsonAsync("/api/admin/nights/route-check", new { from = yesterday, to = $"{Today:yyyy-MM-dd}" })).Content.ReadFromJsonAsync<JsonElement>();
        (asked.GetProperty("done").GetArrayLength(), asked.GetProperty("skipped").GetArrayLength()).Should().Be((1, 1));   // today is not over
        var kept = await Day();
        (kept.GetProperty("stored").GetBoolean(), kept.GetProperty("current").GetBoolean(), kept.GetProperty("flights").GetInt32(), kept.GetProperty("by").GetString()).Should().Be((true, true, 1, "admin"));

        // The same answer as a fresh computation, and the flight alone is read from it too.
        var (read, fresh) = (await Get(period), await Get(period + "&fresh=true"));
        read.GetProperty("stored").GetProperty("current").GetBoolean().Should().BeTrue();
        // No rule on the return over land at this airport: nothing of it is said, kept or computed.
        foreach (var answer in new[] { read, fresh })
        {
            answer.GetProperty("landReturnFt").ValueKind.Should().Be(JsonValueKind.Null);
            answer.GetProperty("flights").EnumerateArray().Should().OnlyContain(f => f.GetProperty("landReturn").ValueKind == JsonValueKind.Null);
        }
        fresh.GetProperty("stored").ValueKind.Should().Be(JsonValueKind.Null);
        read.GetProperty("flights").GetRawText().Should().Be(fresh.GetProperty("flights").GetRawText());
        var flight = read.GetProperty("flights")[0];
        flight.GetProperty("route").GetString().Should().Be("TEST 1A");
        (await Get($"/api/history/route-check/flight?icao24=4ca24e&start={flight.GetProperty("startUtc").GetInt64()}&positions=false")).GetRawText().Should().Be(flight.GetRawText());

        // Other routes: the day stays as it was judged, and says that the rules changed. Asked again, it follows them.
        (await admin.PutAsJsonAsync("/api/airports/EBCI/procedures", Routes(0.2))).EnsureSuccessStatusCode();
        (await Day()).GetProperty("current").GetBoolean().Should().BeFalse();
        var old = await Get(period);
        old.GetProperty("stored").GetProperty("current").GetBoolean().Should().BeFalse();
        old.GetProperty("flights")[0].GetProperty("verdict").GetString().Should().Be(flight.GetProperty("verdict").GetString());
        (await Get(period + "&fresh=true")).GetProperty("flights")[0].GetProperty("verdict").GetString().Should().Be("NoRoute");
        (await admin.PostAsJsonAsync("/api/admin/nights/route-check", new { from = yesterday, to = yesterday })).EnsureSuccessStatusCode();
        (await Get(period)).GetProperty("flights")[0].GetProperty("verdict").GetString().Should().Be("NoRoute");
        (await Day()).GetProperty("current").GetBoolean().Should().BeTrue();

        // Not for the members.
        var member = history.Api.CreateClient();
        (await member.GetAsync("/api/admin/nights/route-check")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    /// <summary>An aircraft under 10 t is counted, and compared with no route.</summary>
    [Theory]
    [InlineData("PC12", 0, 1)]
    [InlineData("B738", 1, 0)]
    public async Task RouteCheck_LeavesLightAircraftOut(string type, int judged, int light)
    {
        using var history = new History([Fly(Midnight(1) + 43200, -39, -1, 9000, 900)], type: type);
        var admin = await history.Api.SignInAsync("admin", "Admin123!");
        async Task<JsonElement> Get(string path) => await admin.GetFromJsonAsync<JsonElement>(path);
        (await admin.PutAsJsonAsync("/api/airports/EBCI/procedures", new
        {
            fixes = Array.Empty<object>(),
            procedures = new[] { new { id = "TEST 1A", kind = "APP", runway = "06", via = Array.Empty<string>(), path = new[] { new[] { Lat, Lon - 0.4 }, new[] { Lat, Lon } } } },
        })).EnsureSuccessStatusCode();
        string yesterday = $"{Today.AddDays(-1):yyyy-MM-dd}", period = $"/api/history/route-check?from={Midnight(1)}&to={Midnight(0)}";
        (await admin.PostAsJsonAsync("/api/admin/nights/route-check", new { from = yesterday, to = yesterday })).EnsureSuccessStatusCode();

        foreach (var answer in new[] { await Get(period), await Get(period + "&fresh=true") })
            (answer.GetProperty("flights").GetArrayLength(), answer.GetProperty("light").GetInt32()).Should().Be((judged, light));
        var day = (await Get("/api/admin/nights/route-check")).GetProperty("days")[0];
        (day.GetProperty("flights").GetInt32(), day.GetProperty("light").GetInt32()).Should().Be((judged, light));

        var start = (await Get(Tracks(Midnight(1), Midnight(0)))).GetProperty("tracks")[0].GetProperty("startUtc").GetInt64();
        (await admin.GetAsync($"/api/history/route-check/flight?icao24=4ca24e&start={start}")).StatusCode.Should().Be(judged == 1 ? HttpStatusCode.OK : HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task FlightAcrossMidnightUtc_IsOneTrack()
    {
        var midnight = Utc(Today.AddDays(-1));
        using var history = new History([Fly(midnight - 295, -39, -1, 9000, 900)]);
        var answer = await (await history.Api.SignInAsync("admin", "Admin123!")).GetFromJsonAsync<JsonElement>(Tracks(midnight - 3600, midnight + 3600));

        var track = answer.GetProperty("tracks").EnumerateArray().Should().ContainSingle().Subject;
        track.GetProperty("kind").GetString().Should().Be("Arrival");
        track.GetProperty("startUtc").GetInt64().Should().Be(midnight - 295);
        track.GetProperty("points").GetArrayLength().Should().Be(60);
        track.GetProperty("points").EnumerateArray().Select(p => p[0].GetDouble()).Should().BeInAscendingOrder();
    }

    /// <summary>The replay shows the same altitude as the live map did: above sea level.</summary>
    [Theory]
    [InlineData(null, 1000 * 0.3048 + 4.75 * 8.3)]               // pressure altitude and QNH 1018
    [InlineData(1300, 1300 * 0.3048 - 151 * 0.3048)]             // satellite altitude, less the geoid
    public async Task Altitudes_AreAboveSeaLevel(int? satelliteFt, double metres)
    {
        var noon = Midnight(1) + 43200;
        using var history = new History([Fly(noon, -10, -1, 1000, 1000).Select(p => p with { SatelliteFt = satelliteFt })]);
        var answer = await history.Api.CreateClient().GetFromJsonAsync<JsonElement>(Tracks(noon, noon + 7200));
        var point  = answer.GetProperty("tracks")[0].GetProperty("points")[0];
        point[3].GetDouble().Should().Be(1000);
        point[8].GetDouble().Should().BeApproximately(metres, 2);
    }

    [Fact]
    public async Task TwoFlightsOfTheSameAircraft_AroundMidnight_StayApart()
    {
        var midnight = Utc(Today.AddDays(-1));
        using var history = new History([Fly(midnight - 900, -39, -1, 9000, 900), Fly(midnight + 200, 1, 39, 900, 9000)]);
        var answer = await (await history.Api.SignInAsync("admin", "Admin123!")).GetFromJsonAsync<JsonElement>(Tracks(midnight - 3600, midnight + 3600));
        answer.GetProperty("tracks").EnumerateArray().Select(t => t.GetProperty("kind").GetString()).Should().Equal("Arrival", "Departure");
    }

    [Fact]
    public async Task Days_AreThoseOfTheAirport_NotUtc()
    {
        // One flight just after midnight in Belgium (still the day before in UTC), one at noon, one the day before
        using var history = new History([
            Fly(Midnight(1) + 600, -39, -1, 9000, 900), Fly(Midnight(1) + 43200, -39, -1, 9000, 900), Fly(Midnight(1) - 3000, -39, -1, 9000, 900)]);
        var answer = await history.Api.CreateClient().GetFromJsonAsync<JsonElement>("/api/history/days");
        var day    = answer.GetProperty("days").EnumerateArray().Should().ContainSingle("a visitor sees yesterday only").Subject;
        day.GetProperty("date").GetString().Should().Be(Today.AddDays(-1).ToString("yyyy-MM-dd"));
        day.GetProperty("tracks").GetInt32().Should().Be(2);
        day.GetProperty("recorded").GetDouble().Should().Be(1);
        day.GetProperty("missing").GetInt32().Should().Be(21, "it is the number of the UTC day of the same date");
    }

    [Fact]
    public async Task Visitor_SeesYesterday_AndNothingOlder()
    {
        using var history = new History([]);
        var client = history.Api.CreateClient();
        (await client.GetAsync(Tracks(Midnight(1), Midnight(0)))).StatusCode.Should().Be(HttpStatusCode.OK);
        (await client.GetAsync(Tracks(Midnight(1) - 1, Midnight(0)))).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        client.DefaultRequestHeaders.Authorization = new("Bearer", "invented");
        (await client.GetAsync(Tracks(Midnight(2), Midnight(1)))).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    /// <summary>At 01:00, yesterday is not saved yet.</summary>
    [Fact]
    public async Task Visitor_AlsoSeesTheDayBefore_UntilYesterdayIsSaved()
    {
        using var history = new History([], saved: d => d < Today.AddDays(-1));
        var client = history.Api.CreateClient();
        var answer = await client.GetFromJsonAsync<JsonElement>("/api/history/days");
        answer.GetProperty("daysBack").GetInt32().Should().Be(2);
        answer.GetProperty("days").EnumerateArray().Select(d => d.GetProperty("recorded").GetDouble() > 0.9).Should().Equal(false, true);
        (await client.GetAsync(Tracks(Midnight(2), Midnight(1)))).StatusCode.Should().Be(HttpStatusCode.OK);
        (await client.GetAsync(Noise(Midnight(2) + 43200))).StatusCode.Should().Be(HttpStatusCode.OK);
        (await client.GetAsync(Tracks(Midnight(2) - 1, Midnight(1)))).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task Account_SeesThisMonthAndTheLastOne_AndNothingOlder()
    {
        using var history = new History([]);
        var client = await history.Api.SignInAsync("admin", "Admin123!");
        var back = KeptDays.Back(Today);
        var answer = await client.GetFromJsonAsync<JsonElement>("/api/history/days");
        answer.GetProperty("days").EnumerateArray().Select(d => d.GetProperty("date").GetString()).Should().HaveCount(back).And.Contain($"{KeptDays.First(Today):yyyy-MM-dd}");
        answer.GetProperty("memberDays").GetInt32().Should().Be(back);
        (await client.GetAsync(Tracks(Midnight(back), Midnight(back - 1)))).StatusCode.Should().Be(HttpStatusCode.OK);
        (await client.GetAsync(Tracks(Midnight(back) - 1, Midnight(back - 1)))).StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task WrongPeriods_AreRefused()
    {
        using var history = new History([]);
        var client = history.Api.CreateClient();
        foreach (var (from, to) in new[] { (Midnight(0), Midnight(1)), (Midnight(1), Midnight(1)), (Midnight(1), Midnight(1) + 48 * 3600 + 1), (-5L, 5L) })
            (await client.GetAsync(Tracks(from, to))).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task HoursAndDaysWithoutData_AreGaps_NotAnEmptySky()
    {
        using var history = new History([], emptyHour: 12, saved: d => d != Today.AddDays(-3));
        var days = (await (await history.Api.SignInAsync("admin", "Admin123!")).GetFromJsonAsync<JsonElement>("/api/history/days"))
            .GetProperty("days").EnumerateArray().ToDictionary(d => d.GetProperty("date").GetString()!);
        var noon = days[Today.AddDays(-1).ToString("yyyy-MM-dd")].GetProperty("gaps").EnumerateArray().Should().ContainSingle().Subject;
        noon.GetProperty("fromUtc").GetInt64().Should().Be(Utc(Today.AddDays(-1)) + 12 * 3600);
        noon.GetProperty("toUtc").GetInt64().Should().Be(Utc(Today.AddDays(-1)) + 13 * 3600);
        days[Today.AddDays(-3).ToString("yyyy-MM-dd")].GetProperty("recorded").GetDouble().Should().BeLessThan(0.2);
    }

    [Fact]
    public async Task Route_OfAPastFlight_IsCheckedWithItsOwnTrack()
    {
        // RYR1055 leaves EBCI for Warsaw: right for a departure to the east, wrong for an arrival
        var noon = Midnight(1) + 43200;
        IEnumerable<TracePoint> Climb(long at) => Fly(at, 1, 39, 1200, 9000).Select(p => p with { VerticalRateFtMin = 1800 });
        using var history = new History([Climb(noon), Fly(noon + 7200, -39, -1, 9000, 900), Climb(Midnight(2) + 43200)], callsign: "RYR1055");
        var client = history.Api.CreateClient();
        string Route(long start) => $"/api/history/route?icao24=4ca24e&start={start}";

        var route = await client.GetFromJsonAsync<JsonElement>(Route(noon));
        route.GetProperty("originAirport").GetProperty("icao").GetString().Should().Be("EBCI");
        route.GetProperty("destinationAirport").GetProperty("icao").GetString().Should().Be("EPMO");
        (await client.GetAsync(Route(noon + 7200))).StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await client.GetAsync(Route(noon + 1))).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await client.GetAsync(Route(Midnight(2) + 43200))).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    // ── Noise of a past period ────────────────────────────────────────────────

    private static string Noise(long from, int minutes = 10) => $"/api/history/noise?from={from}&minutes={minutes}";

    private static List<double?> Total(JsonElement timeline, string point) => timeline.GetProperty("points").EnumerateArray()
        .Single(p => p.GetProperty("pointId").GetString() == point).GetProperty("total_dB").EnumerateArray()
        .Select(l => l.ValueKind == JsonValueKind.Null ? (double?)null : l.GetDouble()).ToList();

    [Fact]
    public async Task Noise_IsHeardWhenTheAircraftIsNear_AndTheHistoryOfTheStationAgrees()
    {
        // 90 m/s to the east, over the airport after 300 s
        var noon = Midnight(1) + 43200;
        using var history = new History([Fly(noon, -27, 26.1, 2500, 2500), Fly(noon + 7200, -27, 26.1, 2500, 2500)], callsign: "TST1");
        var client   = history.Api.CreateClient();
        var station  = (await client.GetFromJsonAsync<JsonElement>("/api/points")).GetProperty("features").EnumerateArray()
            .MinBy(p => Math.Abs(p.GetProperty("geometry").GetProperty("coordinates")[1].GetDouble() - Lat));
        var id       = station.GetProperty("properties").GetProperty("id").GetString()!;
        var over     = (station.GetProperty("geometry").GetProperty("coordinates")[0].GetDouble() - Lon) * 70.9;

        var timeline = await client.GetFromJsonAsync<JsonElement>(Noise(noon));
        timeline.GetProperty("known").GetArrayLength().Should().Be(600);
        var levels = Total(timeline, id);
        var loudest = levels.IndexOf(levels.Max());
        levels[loudest].Should().BeGreaterThan(50);
        loudest.Should().BeCloseTo((int)((over + 27) / 53.1 * 590), 15, "the sound arrives a few seconds after the aircraft is overhead");
        timeline.GetProperty("points").EnumerateArray().SelectMany(p => p.GetProperty("aircraft").EnumerateArray())
            .Select(a => a.GetProperty("callsign").GetString()).Should().OnlyContain(c => c == "TST1");

        var day = await client.GetFromJsonAsync<JsonElement>($"/api/history/points/{id}/noise?from={noon - 3600}&to={noon + 3600}");
        var run = day.GetProperty("runs").EnumerateArray().Should().ContainSingle().Subject;
        (run.GetProperty("first").GetInt32() - 3600).Should().Be(levels.FindIndex(l => l is not null));
        run.GetProperty("lp_dB").EnumerateArray().Select(l => (double?)l.GetDouble()).Should().Equal(levels.Where(l => l is not null), "every second is there");
        var pass = day.GetProperty("levels").GetProperty("passes").EnumerateArray().Should().ContainSingle().Subject;
        pass.GetProperty("callsign").GetString().Should().Be("TST1");
        pass.GetProperty("lmax_dB").GetDouble().Should().BeApproximately(levels.Max()!.Value, 0.06);
        pass.GetProperty("sel_dB").GetDouble().Should().BeGreaterThan(pass.GetProperty("lmax_dB").GetDouble());
        day.GetProperty("levels").GetProperty("lden_dB").ValueKind.Should().Be(JsonValueKind.Null, "two hours have no night");

        // The same aircraft came twice, by day: two passes, no penalty, their energy is spread over the 24 hours
        var whole = (await client.GetFromJsonAsync<JsonElement>($"/api/history/points/{id}/noise?from={Midnight(1)}&to={Midnight(0)}")).GetProperty("levels");
        whole.GetProperty("passes").GetArrayLength().Should().Be(2);
        whole.GetProperty("passes")[1].GetProperty("durationSeconds").GetInt32().Should().BeLessThan(300);
        var energy = whole.GetProperty("passes").EnumerateArray().Sum(p => Math.Pow(10, p.GetProperty("sel_dB").GetDouble() / 10));
        whole.GetProperty("lden_dB").GetDouble().Should().BeApproximately(10 * Math.Log10(energy) - 10 * Math.Log10(86400), 0.11);
    }

    [Fact]
    public async Task Noise_OfAnAddress_IsThatOfAStationAtTheSamePlace_AndIsNotSaved()
    {
        var noon = Midnight(1) + 43200;
        using var history = new History([Fly(noon, -27, 26.1, 2500, 2500)], callsign: "TST1");
        var (owner, visitor) = (await history.Api.SignInAsync("admin", "Admin123!"), history.Api.CreateClient());
        var stations = await visitor.GetStringAsync("/api/points");
        var added    = await owner.PostAsJsonAsync("/api/points/admin", new { name = "Home", lat = Lat, lon = Lon });
        var id       = (await added.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
        string At(double lat, double lon, int minutes = 10) => FormattableString.Invariant($"/api/history/noise/at?lat={lat}&lon={lon}&from={noon}&minutes={minutes}");

        var place = Total(await visitor.GetFromJsonAsync<JsonElement>(At(Lat, Lon)), "place");
        place.Max().Should().BeGreaterThan(50);
        place.Should().Equal(Total(await owner.GetFromJsonAsync<JsonElement>(Noise(noon)), id));

        (await visitor.GetStringAsync("/api/points")).Should().Be(stations);
        foreach (var url in new[] { At(Lat + 1, Lon), At(Lat, Lon - 1), At(Lat, Lon, 11), At(double.NaN, Lon) })
            (await visitor.GetAsync(url)).StatusCode.Should().Be(HttpStatusCode.BadRequest, url);
    }

    // ── Which aircraft was that? ──────────────────────────────────────────────

    /// <summary>Signed in with a new account of this level: 2 Member, 3 Premium.</summary>
    private static async Task<HttpClient> AccountAsync(History history, int level)
    {
        var name = $"level{level}";
        using (var scope = history.Api.Services.CreateScope())
            (await scope.ServiceProvider.GetRequiredService<Microsoft.AspNetCore.Identity.UserManager<Data.Entities.AppUser>>()
                .CreateAsync(new() { UserName = name, Email = name + "@example.com", AccessLevelId = level }, "only-for-the-tests")).Succeeded.Should().BeTrue();
        return await history.Api.SignInAsync(name, "only-for-the-tests");
    }

    [Fact]
    public async Task WhichAircraft_IsForPremiumAccounts()
    {
        using var history = new History([]);
        var (visitor, member, premium) = (history.Api.CreateClient(), await AccountAsync(history, 2), await AccountAsync(history, 3));
        foreach (var (path, asked) in new (string, object)[]
        {
            ("/api/history/place/aircraft", new { lat = Lat, lon = Lon, at = Midnight(1) + 43200 }),
            ("/api/history/place/day", new { lat = Lat, lon = Lon, date = $"{Today.AddDays(-1):yyyy-MM-dd}" }),
        })
        {
            (await visitor.PostAsJsonAsync(path, asked)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
            (await member.PostAsJsonAsync(path, asked)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
            (await premium.PostAsJsonAsync(path, asked)).StatusCode.Should().Be(HttpStatusCode.OK);
        }
    }

    [Fact]
    public async Task WhatIsForecast_IsForPremiumAccounts_AndNeedsAWeekOfPast()
    {
        var noon = Midnight(1) + 43200;
        using var history = new History([Fly(noon, -39, -1, 9000, 900)], saved: day => day >= Today.AddDays(-2), callsign: "TST1");
        await RecordNoise(history, 1);
        (await history.Api.CreateClient().GetAsync("/api/forecast")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await (await AccountAsync(history, 2)).GetAsync("/api/forecast")).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await (await AccountAsync(history, 3)).GetAsync("/api/forecast")).StatusCode.Should().Be(HttpStatusCode.NotFound);

        // A station added since then has no past: the others do not wait for it.
        var owner = await history.Api.SignInAsync("admin", "Admin123!");
        (await owner.PostAsJsonAsync("/api/points/admin", new { id = "F999", name = "New", lat = Lat, lon = Lon, isPublic = true })).EnsureSuccessStatusCode();

        // The day is read once: the arrival from the west lands in the first direction, 06.
        using var scope = history.Api.Services.CreateScope();
        var archive = scope.ServiceProvider.GetRequiredService<Forecast.ForecastArchive>();
        archive.MainRunway()!.Name.Should().Be("06");
        (await archive.CatchUpAsync(default)).Should().Be(1);
        (await archive.CatchUpAsync(default)).Should().Be(0);
        var row = scope.ServiceProvider.GetRequiredService<Data.AppDbContext>().ForecastDays.Single();
        var day = JsonSerializer.Deserialize<Forecast.DayTraffic>(row.Observed!)!;
        day.Moves.Select((h, i) => (h, i)).Where(x => x.h.Sum() > 0).Should().ContainSingle().Which.Should().BeEquivalentTo((new[] { 1, 0, 0, 0 }, 12));
        day.Stations.Values.Should().OnlyContain(s => s.OtherHours.Sum() == 0);
        day.Stations.Should().NotContainKey("F999");
        day.Stations.Values.Sum(s => s.Flows[0]).Should().BeGreaterThan(0);
    }

    [Fact]
    public async Task WhichAircraft_GivesTheOneHeardFirst_WithItsLevelAndItsNearestPoint()
    {
        // Low over the airport at noon + 300 s, then the same one much higher 20 minutes later.
        var noon = Midnight(1) + 43200;
        using var history = new History([Fly(noon, -27, 26.1, 2500, 2500), Fly(noon + 1200, -27, 26.1, 10000, 10000)], callsign: "TST1");
        var client = await AccountAsync(history, 3);
        async Task<JsonElement> Ask(object asked) => await (await client.PostAsJsonAsync("/api/history/place/aircraft", asked)).EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();

        var answer = await Ask(new { lat = Lat, lon = Lon, at = noon + 600, minutes = 20 });
        answer.GetProperty("missing").GetInt32().Should().Be(21, "one of them can be the answer");
        answer.GetProperty("gaps").GetArrayLength().Should().Be(0);
        var found = answer.GetProperty("aircraft").EnumerateArray().ToList();
        found.Should().HaveCount(2);
        found[0].GetProperty("callsign").GetString().Should().Be("TST1");
        found[0].GetProperty("nearestUtc").GetInt64().Should().BeCloseTo(noon + 300, 5);
        found[0].GetProperty("side_m").GetDouble().Should().BeLessThan(30);
        found[0].GetProperty("height_m").GetDouble().Should().BeInRange(500, 700, "2,500 ft above the sea, over ground at 147.5 m");
        found[0].GetProperty("overhead").GetBoolean().Should().BeTrue();
        found[0].GetProperty("lmax_dB").GetDouble().Should().BeGreaterThan(60);
        found[1].GetProperty("overhead").GetBoolean().Should().BeFalse("it is above 7,000 ft");

        // The level is the one that the noise of an address gives.
        var levels = Total(await client.GetFromJsonAsync<JsonElement>(FormattableString.Invariant($"/api/history/noise/at?lat={Lat}&lon={Lon}&from={noon}&minutes=10")), "place");
        found[0].GetProperty("lmax_dB").GetDouble().Should().BeApproximately(levels.Max()!.Value, 0.06);

        // Around another time, nothing; and what cannot be asked.
        (await Ask(new { lat = Lat, lon = Lon, at = noon + 7200, minutes = 10 })).GetProperty("aircraft").GetArrayLength().Should().Be(0);
        foreach (var wrong in new object[] { new { lat = Lat + 1, lon = Lon, at = noon }, new { lat = Lat, lon = Lon, at = noon, minutes = 31 }, new { lat = Lat, lon = Lon, at = noon + 10 * 86400 }, new { at = noon } })
            (await client.PostAsJsonAsync("/api/history/place/aircraft", wrong)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await client.PostAsJsonAsync("/api/history/place/aircraft", new { lat = Lat, lon = Lon, at = noon - 40 * 86400 })).StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task WhichAircraft_SaysWhenDataIsMissing()
    {
        var noon = DateTimeOffset.FromUnixTimeSeconds(Midnight(1) + 43200).UtcDateTime;
        using var history = new History([], emptyHour: noon.Hour);
        var client = await AccountAsync(history, 3);
        var answer = await (await client.PostAsJsonAsync("/api/history/place/aircraft", new { lat = Lat, lon = Lon, at = Midnight(1) + 43200 + 1800 })).Content.ReadFromJsonAsync<JsonElement>();
        answer.GetProperty("gaps").GetArrayLength().Should().Be(1);
    }

    [Fact]
    public async Task FlightsOverhead_AreCountedForADay()
    {
        var noon = Midnight(1) + 43200;
        using var history = new History([Fly(noon, -27, 26.1, 2500, 2500), Fly(noon + 3600, -27, 26.1, 2500, 2500), Fly(noon + 7200, -27, 26.1, 10000, 10000)], callsign: "TST1");
        var client = await AccountAsync(history, 3);
        async Task<List<JsonElement>> Over(double lat, int daysAgo) => (await (await client.PostAsJsonAsync("/api/history/place/day", new { lat, lon = Lon, date = $"{Today.AddDays(-daysAgo):yyyy-MM-dd}" }))
            .EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>()).GetProperty("overhead").EnumerateArray().ToList();

        (await Over(Lat, 1)).Select(o => (o.GetProperty("utc").GetInt64() - noon) / 3600).Should().Equal([0, 1], "the third one is above 7,000 ft");
        (await Over(Lat, 2)).Should().BeEmpty();
        (await Over(Lat + 0.01, 1)).Should().BeEmpty("1.1 km to the side of an aircraft at 600 m: 29° above the horizon");
        (await client.PostAsJsonAsync("/api/history/place/day", new { lat = Lat, lon = Lon, date = $"{Today:yyyy-MM-dd}" })).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Density_CountsEachFlightOnce_NearItsTrack_ByDayAndByNight()
    {
        // Two days ago: at noon and at 02:00 over the airport, and one too high. Yesterday: one at noon.
        var (noon, night, yesterday) = (Midnight(2) + 43200, Midnight(2) + 7200, Midnight(1) + 43200);
        using var history = new History([Fly(noon, -27, 26.1, 2500, 2500), Fly(night, -27, 26.1, 2500, 2500), Fly(noon + 7200, -27, 26.1, 10900, 10900), Fly(yesterday, -27, 26.1, 2500, 2500)],
            saved: day => day < Today && day >= Today.AddDays(-3), callsign: "TST1");
        var visitor = history.Api.CreateClient();
        (await visitor.GetAsync("/api/history/density")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        using (var scope = history.Api.Services.CreateScope())
        {
            var density = scope.ServiceProvider.GetRequiredService<FlightDensityService>();
            (await density.CatchUpAsync(default)).Should().Be(2, "the third day lacks its first hour");
            (await density.CatchUpAsync(default)).Should().Be(0);
        }

        var week = await visitor.GetFromJsonAsync<JsonElement>("/api/history/density?days=7");
        int N(string name) => week.GetProperty(name).GetInt32();
        (N("days"), week.GetProperty("to").GetString()).Should().Be((2, $"{Today.AddDays(-1):yyyy-MM-dd}"));
        var size  = N("width") * N("height");
        var cells = DensityGrid.Unpack(week.GetProperty("cells").GetBytesFromBase64(), 2 * size);
        int At(double lat, double lon, bool atNight = false)
        {
            var (x, y) = DensityGrid.Project(lat, lon);
            return cells[(atNight ? size : 0) + ((int)Math.Floor(y / DensityGrid.CellM) - N("y")) * N("width") + (int)Math.Floor(x / DensityGrid.CellM) - N("x")];
        }
        (At(Lat, Lon), At(Lat, Lon, atNight: true)).Should().Be((3, 1), "the one at 10,900 ft is above the limit");
        (At(Lat, Lon + 0.2), At(Lat + 0.002, Lon)).Should().Be((3, 3), "along the track, and 220 m beside it");
        At(Lat + 0.01, Lon).Should().Be(0, "1.1 km beside it");

        var day = await visitor.GetFromJsonAsync<JsonElement>("/api/history/density?days=1");
        DensityGrid.Unpack(day.GetProperty("cells").GetBytesFromBase64(), 2 * size).Max().Should().Be(1);
        (await visitor.GetAsync("/api/history/density?days=12")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task ReportOfAnAddress_IsFreeForEverybody_ForTheLastSavedDay()
    {
        // Low over the airport at noon and at 02:00; another one that never comes near.
        // At the time of the only weather report of the day: a short period does not read those further away.
        var (noon, night) = (Utc(Today.AddDays(-1)) + 12 * 3600 + 900, Midnight(1) + 7200);
        using var history = new History([Fly(noon, -27, 26.1, 2500, 2500), Fly(night, -27, 26.1, 2500, 2500), Fly(noon + 7200, -39, -28, 9000, 9000)], saved: day => day < Today, callsign: "TST1");
        var visitor = history.Api.CreateClient();
        async Task<HttpResponseMessage> Ask(double lat) => await visitor.PostAsJsonAsync("/api/history/place/report", new { lat, lon = Lon });

        var answer = await (await Ask(Lat)).EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        answer.GetProperty("date").GetString().Should().Be($"{Today.AddDays(-1):yyyy-MM-dd}");
        (answer.GetProperty("overhead").GetProperty("total").GetInt32(), answer.GetProperty("overhead").GetProperty("night").GetInt32()).Should().Be((2, 1));
        answer.GetProperty("overhead").GetProperty("lowestM").GetDouble().Should().BeInRange(500, 700);

        // The levels are those that the noise of a place gives, second by second.
        var noise  = answer.GetProperty("noise");
        var levels = Total(await visitor.GetFromJsonAsync<JsonElement>(FormattableString.Invariant($"/api/history/noise/at?lat={Lat}&lon={Lon}&from={noon}&minutes=10")), "place");
        var passes = noise.GetProperty("levels").GetProperty("passes").EnumerateArray().ToList();
        passes.Should().HaveCount(2);
        passes[1].GetProperty("lmax_dB").GetDouble().Should().BeApproximately(levels.Max()!.Value, 0.06);
        noise.GetProperty("levels").GetProperty("night").GetProperty("leq_dB").GetDouble().Should().BeGreaterThan(20);

        (await Ask(Lat + 0.3)).StatusCode.Should().Be(HttpStatusCode.BadRequest, "low aircraft are not recorded 33 km from the airport");
        (await Ask(500)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    /// <summary>An address hears one flight as the noise of a place gives it when this flight is alone, and without the others when it is not.</summary>
    [Fact]
    public async Task FlightAtAnAddress_IsItsOwnLevel_SecondBySecond()
    {
        var noon = Midnight(1) + 43200;
        using var history = new History([Fly(noon, -20, 20, 2500, 2500), Fly(noon + 3600, -20, 20, 1500, 1500)]);
        var visitor = history.Api.CreateClient();
        async Task<HttpResponseMessage> Ask(double lat, long start) => await visitor.PostAsJsonAsync("/api/history/place/flight", new { lat, lon = Lon, icao24 = "4ca24e", start });

        var answer = await (await Ask(Lat, noon)).EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        answer.GetProperty("startUtc").GetInt64().Should().Be(noon);
        answer.GetProperty("groundM").GetDouble().Should().BeInRange(0, 400);
        var heard  = answer.GetProperty("runs").EnumerateArray().SelectMany(r => r.GetProperty("lp_dB").EnumerateArray().Select((l, i) => (At: r.GetProperty("first").GetInt32() + i, Level: l.GetDouble()))).ToList();
        var levels = Total(await visitor.GetFromJsonAsync<JsonElement>(FormattableString.Invariant($"/api/history/noise/at?lat={Lat}&lon={Lon}&from={noon}&minutes=10")), "place");
        heard.Should().NotBeEmpty().And.OnlyContain(h => h.At < 3000, "the other flight an hour later is not this one");
        foreach (var (at, level) in heard.Where(h => h.At is >= 0 and < 600)) level.Should().BeApproximately(levels[at]!.Value, 0.06);

        (await Ask(Lat, noon + 1)).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await Ask(Lat + 0.3, noon)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await Ask(Lat, Midnight(20))).StatusCode.Should().Be(HttpStatusCode.Unauthorized, "a visitor sees yesterday only");
    }

    [Fact]
    public async Task ReportOfAnAddress_StopsWhenTheTimeOfTheDayIsSpent_AndWhenOneClientAsksTooMuch()
    {
        using var spent = new History([], saved: day => day < Today, settings: ("AddressReport:MinutesPerDay", "0"));
        using var few   = new History([], saved: day => day < Today, settings: ("RateLimiting:AddressReport", "1"));
        var asked = new { lat = Lat, lon = Lon };
        (await spent.Api.CreateClient().PostAsJsonAsync("/api/history/place/report", asked)).StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        var client = few.Api.CreateClient();
        (await client.PostAsJsonAsync("/api/history/place/report", asked)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await client.PostAsJsonAsync("/api/history/place/report", asked)).StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
    }

    [Fact]
    public async Task Settings_OfWhichAircraft_AreTriedThenUsed()
    {
        var noon = Midnight(1) + 43200;
        using var history = new History([Fly(noon, -27, 26.1, 2500, 2500), Fly(noon + 1200, -27, 26.1, 10000, 10000)], callsign: "TST1");
        var (premium, admin) = (await AccountAsync(history, 3), await history.Api.SignInAsync("admin", "Admin123!"));
        foreach (var path in new[] { "forecast", "which-aircraft" })
        {
            (await premium.GetAsync($"/api/admin/{path}/settings")).StatusCode.Should().Be(HttpStatusCode.Forbidden);
            (await premium.PutAsJsonAsync($"/api/admin/{path}/settings", new { })).StatusCode.Should().Be(HttpStatusCode.Forbidden);
            (await premium.PostAsJsonAsync($"/api/admin/{path}/trial", new { })).StatusCode.Should().Be(HttpStatusCode.Forbidden);
            var read = await admin.GetFromJsonAsync<JsonElement>($"/api/admin/{path}/settings");
            read.GetProperty("used").ToString().Should().Be(read.GetProperty("defaults").ToString());
            // Each limit is about a setting that exists.
            read.GetProperty("knobs").EnumerateArray().Select(k => k.GetProperty("name").GetString()).Should().BeEquivalentTo(read.GetProperty("used").EnumerateObject().Select(p => p.Name));
        }

        (await admin.PostAsJsonAsync("/api/points/admin", new { id = "F900", name = "Here", lat = Lat, lon = Lon, isPublic = true })).EnsureSuccessStatusCode();
        async Task<JsonElement> Try(object settings) => await (await admin.PostAsJsonAsync("/api/admin/which-aircraft/trial", new { settings, station = "F900", at = noon + 300 })).EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        var trial = await Try(new { overheadMaxHeightM = 6000, defaultMinutes = 30 });
        trial.GetProperty("before").GetProperty("overhead").GetInt32().Should().Be(1);
        trial.GetProperty("after").GetProperty("overhead").GetInt32().Should().Be(2);
        trial.GetProperty("before").GetProperty("aircraft").GetArrayLength().Should().Be(1);
        trial.GetProperty("after").GetProperty("aircraft").GetArrayLength().Should().Be(2);
        (await admin.PostAsJsonAsync("/api/admin/which-aircraft/trial", new { settings = new { }, station = "nowhere", at = noon })).StatusCode.Should().Be(HttpStatusCode.NotFound);

        // Nothing changed for the visitors until it is saved.
        async Task<JsonElement> Options() => await premium.GetFromJsonAsync<JsonElement>("/api/history/place/options");
        (await Options()).GetProperty("maxMinutes").GetInt32().Should().Be(30);
        (await admin.PutAsJsonAsync("/api/admin/which-aircraft/settings", new { maxMinutes = 45, defaultMinutes = 50 })).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await admin.PutAsJsonAsync("/api/admin/which-aircraft/settings", new { maxMinutes = 45, maxShown = 1 })).StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await Options()).GetProperty("maxMinutes").GetInt32().Should().Be(45);
        var answer = await (await premium.PostAsJsonAsync("/api/history/place/aircraft", new { lat = Lat, lon = Lon, at = noon + 600, minutes = 40 })).EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        var only = answer.GetProperty("aircraft").EnumerateArray().Should().ContainSingle().Subject;
        var path2 = only.GetProperty("path").EnumerateArray().ToList();
        path2.Should().HaveCountGreaterThan(3);
        path2.Should().OnlyContain(p => Math.Abs(p[0].GetDouble() - only.GetProperty("nearestUtc").GetInt64()) <= 91);
    }

    [Fact]
    public async Task Forecast_IsTriedOnThePastDays_AndSavedForecastsAreNotRewritten()
    {
        using var history = new History([]);
        var admin = await history.Api.SignInAsync("admin", "Admin123!");
        (await admin.PostAsJsonAsync("/api/admin/forecast/trial", new { })).StatusCode.Should().Be(HttpStatusCode.NotFound, "no past yet");
        (await admin.PostAsJsonAsync("/api/points/admin", new { id = "F900", name = "Here", lat = Lat, lon = Lon, isPublic = true })).EnsureSuccessStatusCode();

        // Twelve days: one takeoff heard each hour from 6 to 22, always towards 24, with the wind of the west.
        using var scope = history.Api.Services.CreateScope();
        var (db, points, airports) = (scope.ServiceProvider.GetRequiredService<Data.AppDbContext>(), scope.ServiceProvider.GetRequiredService<PointsDataService>(), scope.ServiceProvider.GetRequiredService<Airports>());
        var series = points.SeriesOf(airports.Current.Icao, points.VisibleTo(null).Single(p => p.Id == "F900"));
        var winds  = Enumerable.Repeat(Forecast.HourWind.Of(240, 10, false), 24).ToArray();
        var moves  = Enumerable.Range(0, 24).Select(h => h is < 6 or > 22 ? new int[4] : [0, 0, 1, 2]).ToArray();
        var hours  = moves.Select(m => m[3]).ToArray();
        var day    = new Forecast.DayTraffic(Enumerable.Repeat(true, 24).ToArray(), moves, winds, new() { ["F900"] = new(series, [0, 0, 0, hours.Sum()], hours, new int[24]) });
        Forecast.DayForecast Told(bool rebuilt) => new(0, 0, rebuilt, Enumerable.Range(0, 8).Select(_ => new Forecast.BlockWind(winds[0], 0)).ToArray(),
            new() { ["F900"] = Enumerable.Range(0, 8).Select(_ => (Forecast.BlockNoise?)new(0, 1, 0)).ToArray() }, winds, "old");
        for (var ago = 12; ago >= 1; ago--)
            db.ForecastDays.Add(new() { Airport = airports.Current.Icao, Date = $"{Today.AddDays(-ago):yyyy-MM-dd}", Stations = "x", Observed = JsonSerializer.Serialize(day), Forecast = JsonSerializer.Serialize(Told(rebuilt: ago != 1)) });
        await db.SaveChangesAsync();
        scope.ServiceProvider.GetRequiredService<Forecast.ForecastState>().Latest.Clear();

        // The one told before its day stays as it was; those made afterwards follow the settings.
        var forecast = await admin.GetFromJsonAsync<JsonElement>("/api/forecast");
        int Noon(JsonElement d) => d.GetProperty("stations").GetProperty("F900")[4].GetProperty("passes").GetInt32();
        Noon(forecast.GetProperty("past")[0]).Should().Be(1);
        Noon(forecast.GetProperty("past")[1]).Should().Be(6);

        var trial = await (await admin.PostAsJsonAsync("/api/admin/forecast/trial", new { busyFrom = 6, blockHours = 3 })).EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        trial.GetProperty("days").GetInt32().Should().Be(5, "seven days are needed before each one");
        trial.GetProperty("before").GetProperty("right").GetDouble().Should().Be(1);
        trial.GetProperty("before").GetProperty("matrix")[2].EnumerateArray().Sum(n => n.GetInt32()).Should().Be(0);
        trial.GetProperty("after").GetProperty("matrix")[2][2].GetInt32().Should().BeGreaterThan(0, "6 is now busy");
        var sweep = await (await admin.PostAsJsonAsync("/api/admin/forecast/sweep", new { settings = new { }, name = "sameWeekday" })).EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        sweep.EnumerateArray().Should().HaveCount(9).And.OnlyContain(p => p.GetProperty("right").GetDouble() == 1);
        (await admin.PostAsJsonAsync("/api/admin/forecast/sweep", new { settings = new { }, name = "x" })).StatusCode.Should().Be(HttpStatusCode.BadRequest);

        (await admin.PutAsJsonAsync("/api/admin/forecast/settings", new { blockHours = 6, calmBelow = 5, busyFrom = 15 })).StatusCode.Should().Be(HttpStatusCode.NoContent);
        forecast = await admin.GetFromJsonAsync<JsonElement>("/api/forecast");
        forecast.GetProperty("past").EnumerateArray().Take(2).Select(d => d.GetProperty("blockHours").GetInt32()).Should().Equal(3, 6);
    }

    /// <summary>What was computed for one person is kept for the next ones: it must not reach them.</summary>
    [Fact]
    public async Task Noise_OfAPrivatePoint_IsForItsOwnerOnly()
    {
        var noon = Midnight(1) + 43200;
        using var history = new History([Fly(noon, -27, 26.1, 2500, 2500)], callsign: "TST1");
        var (owner, visitor) = (await history.Api.SignInAsync("admin", "Admin123!"), history.Api.CreateClient());
        var before = await visitor.GetStringAsync(Noise(noon));
        var added  = await owner.PostAsJsonAsync("/api/points/admin", new { name = "Home", lat = Lat, lon = Lon });
        var id     = (await added.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
        var day    = $"/api/history/points/{id}/noise?from={noon}&to={noon + 600}";

        var seen = await owner.GetFromJsonAsync<JsonElement>(Noise(noon));
        Total(seen, id).Max().Should().BeGreaterThan(50);
        (await owner.GetFromJsonAsync<JsonElement>(day)).GetProperty("runs").GetArrayLength().Should().BeGreaterThan(0);

        (await visitor.GetStringAsync(Noise(noon))).Should().Be(before);
        (await visitor.GetAsync(day)).StatusCode.Should().Be(HttpStatusCode.NotFound);
        seen.GetProperty("points").GetArrayLength().Should().Be(JsonDocument.Parse(before).RootElement.GetProperty("points").GetArrayLength() + 1);
    }

    // ── Noise computed each morning ───────────────────────────────────────────

    private static Task<int> RecordNoise(History history, int days)
        => ActivatorUtilities.CreateInstance<NoiseRecorder>(history.Api.Services).SaveAsync(Enumerable.Range(1, days).Select(back => Today.AddDays(-back)).ToList(), false, null, null, default);

    [Fact]
    public async Task NoiseOfPastDays_IsComputedOnce_ForThePublicStations()
    {
        var noon = Midnight(1) + 43200;
        // The day of 3 days ago has only its end: it is not computed.
        using var history = new History([Fly(noon, -27, 26.1, 2500, 2500), Fly(noon - 86400, -27, 26.1, 2500, 2500)],
            saved: day => day != Today.AddDays(-4), callsign: "TST1");
        var (owner, visitor) = (await history.Api.SignInAsync("admin", "Admin123!"), history.Api.CreateClient());
        var added = await (await owner.PostAsJsonAsync("/api/points/admin", new { name = "Home", lat = Lat, lon = Lon })).Content.ReadFromJsonAsync<JsonElement>();
        var points = history.Api.Services.GetRequiredService<PointsDataService>();
        var station = points.VisibleTo(null).Where(p => p.Enabled).MinBy(p => Math.Abs(p.Lat - Lat))!;
        var day     = $"/api/history/points/{station.Id}/noise?from={Midnight(1)}&to={Midnight(0)}";
        var before  = await visitor.GetStringAsync(day);

        (await visitor.GetFromJsonAsync<JsonElement>($"/api/history/points/{station.Id}/levels?days=7")).GetProperty("days").GetArrayLength().Should().Be(0);
        (await RecordNoise(history, 3)).Should().Be(2 * points.VisibleTo(null).Count(p => p.Enabled));
        (await RecordNoise(history, 3)).Should().Be(0);

        var store  = history.Api.Services.GetRequiredService<INoiseDayStore>();
        var series = points.SeriesOf("EBCI", station);
        var kept   = (await store.ReadDetailAsync(series, Today.AddDays(-1), default))!;
        JsonSerializer.Serialize(PastNoiseService.Unpack(kept)).Should().Be(
            JsonSerializer.Serialize(JsonSerializer.Deserialize<StationNoise>(before, new JsonSerializerOptions(JsonSerializerDefaults.Web))));

        // Over several days the energy is the same as over one of them: the days are alike.
        var levels = await visitor.GetFromJsonAsync<JsonElement>($"/api/history/points/{station.Id}/levels?days=6");
        levels.GetProperty("days").EnumerateArray().Select(d => d.GetProperty("date").GetString())
            .Should().Equal($"{Today.AddDays(-2):yyyy-MM-dd}", $"{Today.AddDays(-1):yyyy-MM-dd}");
        var one = JsonDocument.Parse(before).RootElement.GetProperty("levels").GetProperty("lden_dB").GetDouble();
        levels.GetProperty("levels").GetProperty("lden_dB").GetDouble().Should().BeApproximately(one, 0.2);
        levels.GetProperty("levels").GetProperty("passCount").GetInt32().Should().Be(2);
        levels.GetProperty("levels").GetProperty("zone").ValueKind.Should().Be(JsonValueKind.Null, "two days are not a year");

        var home = added.GetProperty("id").GetString();
        (await owner.GetFromJsonAsync<JsonElement>($"/api/history/points/{home}/levels")).GetProperty("days").GetArrayLength().Should().Be(0);
        (await visitor.GetAsync($"/api/history/points/{home}/levels")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await visitor.GetAsync($"/api/history/points/{station.Id}/levels?days=367")).StatusCode.Should().Be(HttpStatusCode.BadRequest);

        // A station that moves is another series: its days are computed again.
        points.SeriesOf("EBCI", station with { Lat = station.Lat + 0.001 }).Should().NotBe(series);
    }

    [Fact]
    public async Task Trial_GivesTheDayWithOtherSettings_AndChangesNothing()
    {
        var noon = Midnight(1) + 43200;
        using var history = new History([Fly(noon, -27, 26.1, 2500, 2500)], callsign: "TST1");
        var admin   = await history.Api.SignInAsync("admin", "Admin123!");
        var points  = history.Api.Services.GetRequiredService<PointsDataService>();
        var station = points.VisibleTo(null).Where(p => p.Enabled).MinBy(p => Math.Abs(p.Lat - Lat))!;
        var cone    = points.ConeOf(station);
        async Task<HttpResponseMessage> Ask(double angle, double correction, int ago = 1) => await admin.PostAsJsonAsync("/api/admin/stations/trial", new
            { pointId = station.Id, date = Today.AddDays(-ago), coneHalfAngleDeg = angle, influenceRadiusKm = cone.Length_km, settings = new { correctionDb = correction } });
        async Task<(JsonElement Now, JsonElement Tried)> Try(double angle, double correction)
        {
            var found = await (await Ask(angle, correction)).Content.ReadFromJsonAsync<JsonElement>();
            return (found.GetProperty("now"), found.GetProperty("tried"));
        }

        var (now, same) = await Try(cone.HalfAngle_deg, 0);
        now.GetProperty("passCount").GetInt32().Should().Be(1);
        same.GetRawText().Should().Be(now.GetRawText(), "the same settings give the same day");
        var (_, louder) = await Try(cone.HalfAngle_deg, 3);
        louder.GetProperty("passes")[0].GetProperty("lmax_dB").GetDouble().Should().BeApproximately(now.GetProperty("passes")[0].GetProperty("lmax_dB").GetDouble() + 3, 0.11);
        var (still, narrow) = await Try(5, 0);
        narrow.GetProperty("passCount").GetInt32().Should().BeLessThanOrEqualTo(1);
        still.GetRawText().Should().Be(now.GetRawText());
        points.Find(station.Id, null).Should().Be(station);

        // A private station too, for an administrator.
        var added = await (await admin.PostAsJsonAsync("/api/points/admin", new { name = "Home", lat = Lat, lon = Lon })).Content.ReadFromJsonAsync<JsonElement>();
        var home  = await (await admin.PostAsJsonAsync("/api/admin/stations/trial", new
            { pointId = added.GetProperty("id").GetString(), date = Today.AddDays(-1), coneHalfAngleDeg = 80, influenceRadiusKm = 5, settings = new { correctionDb = 2 } })).Content.ReadFromJsonAsync<JsonElement>();
        home.GetProperty("now").GetProperty("passCount").GetInt32().Should().Be(1);
        home.GetProperty("tried").GetProperty("lden_dB").GetDouble().Should().BeGreaterThan(home.GetProperty("now").GetProperty("lden_dB").GetDouble() + 1.5);

        (await Ask(80, 0, ago: 0)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await Ask(99, 0)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    /// <summary>The runner of the agent on the folder of this history. The archives are never reached.</summary>
    private static Task<bool> Run(History history, RunRequest? request, Func<CancellationToken, Task<IReadOnlyList<ActiveAirport>>>? recorded = null)
    {
        var services = history.Api.Services;
        var logs     = LoggerFactory.Create(b => b.AddProvider(new RunLogProvider()));
        var tracks   = (FolderTrackStore)services.GetRequiredService<ITrackReader>();
        var recorder = new TrackRecorder(new HttpClient(new NoWeb()), logs.CreateLogger<TrackRecorder>(), new TrackedAirport("EBCI", Lat, Lon, ElevationM), new TrackArea()) { RetryDelay = TimeSpan.Zero };
        var noise    = ActivatorUtilities.CreateInstance<NoiseRecorder>(services, logs.CreateLogger<NoiseRecorder>());
        return new NightRunner(recorder, tracks, services.GetRequiredService<TrackHistoryService>(), noise, services.GetRequiredService<Airports>(),
            services.GetRequiredService<IRunStore>(), logs.CreateLogger<NightRunner>(), recorded ?? (_ => Task.FromResult<IReadOnlyList<ActiveAirport>>([services.GetRequiredService<Airports>().Default]))).RunAsync(request, default);
    }

    private sealed class NoWeb : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct) => throw new HttpRequestException("no web in the tests");
    }

    [Fact]
    public async Task Console_ShowsTheDays_AndWhatMadeTheNoise_AndRunsWhatIsAsked()
    {
        var noon = Midnight(1) + 43200;
        using var history = new History([Fly(noon, -27, 26.1, 2500, 2500), Fly(noon - 86400, -27, 26.1, 2500, 2500)], callsign: "TST12");
        var admin = await history.Api.SignInAsync("admin", "Admin123!");
        async Task<JsonElement> Get(string path) => await admin.GetFromJsonAsync<JsonElement>("/api/admin/nights" + path);
        async Task<HttpStatusCode> Ask(object ask) => (await admin.PostAsJsonAsync("/api/admin/nights/runs", ask)).StatusCode;
        string Day(int ago) => $"{Today.AddDays(-ago):yyyy-MM-dd}";

        (await Get("?days=7")).GetProperty("completion").GetDouble().Should().Be(0);
        (await Run(history, new RunRequest("r0", DateTime.UtcNow, "admin", Today.AddDays(-2), Today.AddDays(-1), Flights: false, OnlyMissing: true))).Should().BeTrue();
        await Get("/runs");                                          // the console notices that a run has ended
        var seen = await Get("?days=7");
        var days = seen.GetProperty("days").EnumerateArray().ToList();
        var stations = seen.GetProperty("stations").GetArrayLength();
        days.Select(d => d.GetProperty("stations").GetInt32()).Should().Equal(0, 0, 0, 0, 0, stations, stations);
        days[^1].GetProperty("linked").GetBoolean().Should().BeTrue();
        // The day has one report, at 12:20 UTC, and it only gives the pressure.
        var metar = days[^1].GetProperty("metar").GetString()!;
        metar.Should().HaveLength((int)((Midnight(0) - Midnight(1)) / 1800));
        metar.Where(c => c != '0').Should().Equal('1');
        (days[^1].GetProperty("fromUtc").GetInt64() + metar.IndexOf('1') * 1800).Should().Be(Utc(Today.AddDays(-1)) + 12 * 3600);
        seen.GetProperty("completion").GetDouble().Should().BeApproximately(2 / 7.0, 1e-3);
        var type = seen.GetProperty("links").GetProperty("types").EnumerateArray().Should().ContainSingle().Subject;
        type.GetProperty("name").GetString().Should().Be("B738");
        type.GetProperty("flights").GetInt32().Should().Be(2);
        type.GetProperty("passes").GetInt32().Should().BePositive();
        seen.GetProperty("links").GetProperty("airlines")[0].GetProperty("name").GetString().Should().Be("TST");
        seen.GetProperty("links").GetProperty("hours")[12].GetProperty("flights").GetInt32().Should().Be(2);

        // Asked again: one at a time, taken by the agent, then told
        (await Ask(new { from = Day(1), to = Day(0) })).Should().Be(HttpStatusCode.BadRequest);
        (await Ask(new { from = Day(5), to = Day(1), flights = true })).Should().Be(HttpStatusCode.BadRequest);
        (await Ask(new { from = Day(1), to = Day(1), pointId = "none" })).Should().Be(HttpStatusCode.NotFound);
        (await Ask(new { from = Day(1), to = Day(1), pointId = "VNT104" })).Should().Be(HttpStatusCode.Accepted);
        (await Ask(new { from = Day(1), to = Day(1) })).Should().Be(HttpStatusCode.Conflict);
        var waiting = (await Get("/runs")).GetProperty("waiting").EnumerateArray().Should().ContainSingle().Subject;
        waiting.GetProperty("askedBy").GetString().Should().Be("admin");
        var request = (await history.Api.Services.GetRequiredService<IRunStore>().RequestsAsync(default)).Single();
        (await Run(history, request)).Should().BeTrue();

        var runs = await Get("/runs");
        runs.GetProperty("waiting").GetArrayLength().Should().Be(0);
        var last = runs.GetProperty("runs")[0].GetProperty("run");
        last.GetProperty("state").GetString().Should().Be("Done");
        last.GetProperty("agent").GetString().Should().Be(RunLog.Version).And.NotBeNullOrEmpty();
        last.GetProperty("steps").EnumerateArray().Should().ContainSingle().Which.GetProperty("count").GetInt32().Should().Be(1, "one station was asked");
        (await Get("/runs/" + last.GetProperty("id").GetString())).GetProperty("lines").EnumerateArray().Select(l => l.GetProperty("text").GetString())
            .Should().Contain(l => l!.Contains("of VNT104")).And.Contain(l => l!.Contains("1 station(s) computed"));
        (await admin.GetAsync("/api/admin/nights/runs/none")).StatusCode.Should().Be(HttpStatusCode.NotFound);

        // Some stations and some days, which do not follow one another
        (await Ask(new { from = Day(5), to = Day(2), days = new[] { Day(5), Day(3) } })).Should().Be(HttpStatusCode.BadRequest, "the period is that of the days");
        (await Ask(new { from = Day(5), to = Day(2), pointIds = new[] { "VNT104", "none" } })).Should().Be(HttpStatusCode.NotFound);
        (await Ask(new { from = $"{KeptDays.First(Today).AddDays(-1):yyyy-MM-dd}", to = Day(1) })).Should().Be(HttpStatusCode.BadRequest, "it is no longer kept");
        (await Ask(new { from = Day(5), to = Day(2), pointIds = new[] { "VNT104", "VNT105" }, days = new[] { Day(5), Day(2) } })).Should().Be(HttpStatusCode.Accepted);
        request = (await history.Api.Services.GetRequiredService<IRunStore>().RequestsAsync(default)).Single(r => r.Days is not null);
        (await Run(history, request)).Should().BeTrue();
        last = (await Get("/runs")).GetProperty("runs")[0].GetProperty("run");
        last.GetProperty("steps").EnumerateArray().Select(s => (s.GetProperty("date").GetString(), s.GetProperty("count").GetInt32())).Should().Equal((Day(2), 2), (Day(5), 2));
        (await Get("?days=0")).GetProperty("days").GetArrayLength().Should().Be(KeptDays.Back(Today));
    }

    /// <summary>A day in Belgium starts in the UTC day before: reading its flights again without that one left it without noise.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task FlightsReadAgain_AlsoLookForTheDayBefore_OnlyWhenItIsMissing(bool savedBefore)
    {
        var (day, before) = (Today.AddDays(-3), Today.AddDays(-4));
        using var history = new History([], saved: d => savedBefore || d != before);
        await Run(history, new RunRequest("r1", DateTime.UtcNow, "admin", day, day, Flights: true));

        var steps = (await history.Api.Services.GetRequiredService<IRunStore>().ListAsync(DateTime.UtcNow.AddHours(-1), default))[0].Steps;
        steps.Where(s => s.Kind == RunKind.Flights).Select(s => s.Date).Should().Equal(savedBefore ? [day] : [day, before]);
    }

    [Fact]
    public void HalfHours_KeepTheBestReport_AndForgetWhatIsOutside()
    {
        static WeatherReport At(int hour, int minute, string metar) => new(new DateTime(2026, 12, 22, hour, minute, 0, DateTimeKind.Utc), metar);
        const string whole = "EBCI 220020Z 06005KT CAVOK M01/M01 Q1018";
        var from = new DateTimeOffset(2026, 12, 22, 0, 0, 0, TimeSpan.Zero).ToUnixTimeSeconds();
        Services.PastWeather.HalfHours([At(0, 20, whole), At(0, 25, "EBCI Q1018"), At(1, 20, "EBCI 220120Z NIL"), At(2, 0, whole)], from, from + 7200)
            .Should().Be("2010");
    }

    [Fact]
    public async Task AirportReport_CountsAFlightOnce_AndKeepsTheEnergyOfEachStation()
    {
        var noon = Midnight(1) + 43200;
        using var history = new History([Fly(noon, -27, 26.1, 2500, 2500)], callsign: "TST12");
        var admin = await history.Api.SignInAsync("admin", "Admin123!");
        async Task<JsonElement> Get(string path) => await admin.GetFromJsonAsync<JsonElement>("/api/admin/nights/report" + path);
        string Day(int ago) => $"/{Today.AddDays(-ago):yyyy-MM-dd}";

        var head = await Get("");
        head.GetProperty("days").EnumerateArray().Last().GetString().Should().Be(Day(1)[1..]);
        head.GetProperty("runways")[0].GetArrayLength().Should().Be(4);
        (await Get(Day(1))).GetProperty("stations").GetArrayLength().Should().Be(0, "nothing is computed yet, and the report computes nothing");
        // The nights before are there already: the nightly run only computes the last two.
        var (points, noise) = (history.Api.Services.GetRequiredService<PointsDataService>(), history.Api.Services.GetRequiredService<INoiseDayStore>());
        var shown = points.GetAllRaw().Where(p => p is { Enabled: true, IsPublic: true }).ToList();
        var ebci  = history.Api.Services.GetRequiredService<Airports>().Default;
        for (var back = 3; back <= KeptDays.Back(Today); back++)
        {
            foreach (var p in shown) await noise.SaveAsync(points.SeriesOf("EBCI", p), new NoiseDay(Today.AddDays(-back), CosmosTrackStore.Version, [], null, 0), [], default);
            await noise.SaveLinksAsync("EBCI", NoiseLinks.Of(Today.AddDays(-back), ebci, [], []) with { Stations = shown.Count }, default);
        }
        (await Run(history, null)).Should().BeTrue();
        (await history.Api.Services.GetRequiredService<IRunStore>().ListAsync(DateTime.UtcNow.AddHours(-1), default))[0].Steps
            .Where(s => s.Kind == RunKind.Noise).Select(s => (s.Date, s.Count)).Should().Equal((Today.AddDays(-1), shown.Count), (Today.AddDays(-2), shown.Count));

        var day = await Get(Day(1));
        var stations = day.GetProperty("stations").EnumerateArray().ToList();
        stations.Should().HaveCount(head.GetProperty("stations").GetArrayLength());
        var event1 = day.GetProperty("events").EnumerateArray().Should().ContainSingle("one flight is one event, whatever the number of stations").Subject;
        event1.GetProperty("type").GetString().Should().Be("B738");
        event1.GetProperty("stations").GetInt32().Should().Be(stations.Count(s => s.GetProperty("passes").GetInt32() > 0));

        var loudest = stations.Single(s => s.GetProperty("id").GetString() == event1.GetProperty("stationId").GetString());
        loudest.GetProperty("lmax_dB").GetDouble().Should().BeApproximately(event1.GetProperty("lmax_dB").GetDouble(), 0.1);
        // The mean of the day is the one of the public answer.
        var energy = loudest.GetProperty("energy").EnumerateArray().Select(e => e.GetDouble()).ToList();
        var known  = loudest.GetProperty("seconds").EnumerateArray().Select(e => e.GetInt32()).ToList();
        known.Sum().Should().Be((int)(Midnight(0) - Midnight(1)));
        var levels = (await admin.GetFromJsonAsync<JsonElement>($"/api/history/points/{loudest.GetProperty("id").GetString()}/noise?from={Midnight(1)}&to={Midnight(0)}")).GetProperty("levels");
        (10 * Math.Log10(energy.Skip(7).Take(12).Sum() / known.Skip(7).Take(12).Sum())).Should().BeApproximately(levels.GetProperty("day").GetProperty("leq_dB").GetDouble(), 0.1);

        (await admin.GetAsync("/api/admin/nights/report" + Day(0))).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await history.Api.CreateClient().GetAsync("/api/admin/nights/report")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task ARunThatFails_SaysWhy_AndStillDoesTheRest()
    {
        using var history = new History([Fly(Midnight(1) + 43200, -27, 26.1, 2500, 2500)], saved: day => day >= Today.AddDays(-2));
        // Three days back, the flights are not there and cannot be read.
        (await Run(history, new RunRequest("r1", DateTime.UtcNow, "admin", Today.AddDays(-2), Today.AddDays(-1), Flights: true, OnlyMissing: true))).Should().BeFalse();
        var store = history.Api.Services.GetRequiredService<IRunStore>();
        var run   = (await store.ListAsync(DateTime.UtcNow.AddHours(-1), default)).Should().ContainSingle().Subject;
        run.State.Should().Be(RunState.Failed);
        run.Steps.Select(s => (s.Kind, s.State)).Should().Equal((RunKind.Flights, RunState.Failed), (RunKind.Noise, RunState.Done), (RunKind.Noise, RunState.Skipped));
        (await store.ReadAsync(run.Id, default))!.Lines.Should().Contain(l => l.Level == "Error");

        (await Run(history, null, _ => throw new HttpRequestException("the site sleeps"))).Should().BeFalse();
        (await store.ReadAsync((await store.ListAsync(DateTime.UtcNow.AddHours(-1), default))[0].Id, default))!.Lines.Should().Contain(l => l.Text.Contains("the site sleeps"));
    }

    [Fact]
    public async Task ARunThatLacksADay_DoesNotSayThatEverythingIsThere()
    {
        using var history = new History([Fly(Midnight(1) + 43200, -27, 26.1, 2500, 2500)], saved: day => day >= Today.AddDays(-2));
        async Task<string> End(int from)
        {
            (await Run(history, new RunRequest("r1", DateTime.UtcNow, "admin", Today.AddDays(-from), Today.AddDays(-1), Flights: false))).Should().BeTrue();
            var store = history.Api.Services.GetRequiredService<IRunStore>();
            return (await store.ReadAsync((await store.ListAsync(DateTime.UtcNow.AddHours(-1), default))[0].Id, default))!.Lines![^1].Text;
        }
        (await End(2)).Should().Be("[Run] Some days are still missing: the next run looks for them again.");
        (await End(1)).Should().Be("[Run] Everything is there.");
    }

    [Fact]
    public async Task ADayWithoutFlights_SaysWhetherTheSourceOrTheAgentLacksIt()
    {
        using var history = new History([Fly(Midnight(1) + 43200, -27, 26.1, 2500, 2500)], saved: day => day < Today.AddDays(-1));
        var admin = await history.Api.SignInAsync("admin", "Admin123!");
        var store = history.Api.Services.GetRequiredService<IRunStore>();
        async Task<JsonElement> Yesterday()
        {
            await admin.GetAsync("/api/admin/nights/runs");          // the console notices that a run has ended
            return (await admin.GetFromJsonAsync<JsonElement>("/api/admin/nights?days=7")).GetProperty("days")[6].GetProperty("lack");
        }
        (await Yesterday()).GetProperty("kind").GetString().Should().Be("NotRead");

        var now = DateTime.UtcNow;
        await store.SaveAsync(new NightRun(CosmosRunStore.IdOf(now), null, now, now, now, RunState.Done, null, 1,
            [new RunStep(RunKind.Flights, Today.AddDays(-1), RunState.Skipped, 0, 1, "The archive is not published.", "EBLG")], []), default);
        var lack = await Yesterday();
        lack.GetProperty("kind").GetString().Should().Be("NotPublished", "the archive of a day is the same for every airport");
        lack.GetProperty("lookedUtc").GetDateTime().Should().BeCloseTo(now, TimeSpan.FromSeconds(1));
    }

    [Theory]
    [InlineData("31:Skipped", LackKind.NotPublished)]
    [InlineData("", LackKind.NotRead)]
    [InlineData("31:Failed", LackKind.Failed)]
    [InlineData("31:Skipped 31:Failed", LackKind.NotPublished)]      // the latest first
    [InlineData("31:Failed@EBLG", LackKind.NotRead)]                 // that of another airport
    [InlineData("30:Skipped", LackKind.NotRead)]
    public void TheLastLook_SaysWhyADayLacks(string steps, LackKind kind)
    {
        var at   = new DateTime(2027, 1, 1, 10, 30, 0, DateTimeKind.Utc);
        var runs = steps.Split(' ', StringSplitOptions.RemoveEmptyEntries).Select(s => s.Split(':', '@')).Select((s, i) => new NightRun($"{i}", null, at, at.AddDays(-i), at, RunState.Done, null, 1,
            [new RunStep(RunKind.Flights, new DateOnly(2026, 12, int.Parse(s[0])), Enum.Parse<RunState>(s[1]), 0, 1, null, s.Length > 2 ? s[2] : "EBCI")], null)).ToList();
        NightConsoleService.LackOf([new DateOnly(2026, 12, 31)], runs, "EBCI")!.Kind.Should().Be(kind);
        NightConsoleService.LackOf([], runs, "EBCI").Should().BeNull();
    }

    /// <summary>The site writes the request with the options of the database, Azure Functions reads it with its own.</summary>
    [Fact]
    public void ARequest_IsReadByTheTrigger()
    {
        var asked = new CosmosRunStore.RequestDocument("r1", "EBCI", new RunRequest("r1", DateTime.UtcNow, "admin", Today.AddDays(-2), Today, true, null, true, "EBCI", ["VNT104", "VNT105"], [Today.AddDays(-2), Today]), 86400);
        var text  = JsonSerializer.Serialize(asked, CosmosTrackStore.ClientOptions.UseSystemTextJsonSerializerWithOptions);
        text.Should().Contain("\"airport\":\"EBCI\"").And.Contain("\"ttl\":86400");
        JsonSerializer.Deserialize<CosmosRunStore.RequestDocument>(text, new JsonSerializerOptions { PropertyNameCaseInsensitive = true }).Should().BeEquivalentTo(asked);
    }

    [Fact]
    public void ARunThatIsSilent_WasCut_AndTheNextOneIsKnown()
    {
        var now = new DateTime(2026, 12, 24, 5, 0, 0, DateTimeKind.Utc);
        var run = new NightRun("1", null, now.AddHours(-1), null, now.AddMinutes(-6), RunState.Running, null, 1, [], null);
        run.IsCut(now).Should().BeTrue();
        (run with { SeenUtc = now.AddMinutes(-1) }).IsCut(now).Should().BeFalse();
        NightConsoleService.Next(now).Should().Be(now.Date.AddHours(10.5));
        NightConsoleService.Next(now.Date).Should().Be(now.Date.AddMinutes(15));
        NightConsoleService.Next(now.Date.AddMinutes(15)).Should().Be(now.Date.AddHours(4.5));
        NightConsoleService.Next(now.Date.AddHours(11)).Should().Be(now.Date.AddDays(1).AddMinutes(15));
        NoiseLinks.Airline("RYR12AB").Should().Be("RYR");
        NoiseLinks.Airline("OOABC").Should().Be("Private or other");
    }

    [Fact]
    public async Task Night_IsTheLastCompleteOne_ForEverybody_AndTheOthersWithAnAccount()
    {
        // Yesterday at 01:00, and the evening before at 23:30
        using var history = new History([Fly(Midnight(1) + 3600, -27, 26.1, 2500, 2500), Fly(Midnight(1) - 1800, -27, 26.1, 2500, 2500)], callsign: "TST1");
        var (owner, visitor) = (await history.Api.SignInAsync("admin", "Admin123!"), history.Api.CreateClient());
        var station = history.Api.Services.GetRequiredService<PointsDataService>().VisibleTo(null).Where(p => p.Enabled).MinBy(p => Math.Abs(p.Lat - Lat))!;
        string Night(string id, int? evening = null) => $"/api/history/points/{id}/night" + (evening is { } e ? $"?date={Today.AddDays(-e):yyyy-MM-dd}" : "");

        var empty = await visitor.GetFromJsonAsync<JsonElement>(Night(station.Id));
        (empty.GetProperty("nights").GetArrayLength(), empty.GetProperty("night").ValueKind).Should().Be((0, JsonValueKind.Null), "a public station is never computed here");

        await RecordNoise(history, 4);
        history.Api.Services.GetRequiredService<PastNoiseService>().Forget();
        var seen  = await visitor.GetFromJsonAsync<JsonElement>(Night(station.Id));
        var night = seen.GetProperty("night");
        seen.GetProperty("nights").EnumerateArray().Select(n => n.GetString()).Should().Equal($"{Today.AddDays(-2):yyyy-MM-dd}");
        night.GetProperty("evening").GetString().Should().Be($"{Today.AddDays(-2):yyyy-MM-dd}");
        night.GetProperty("passes").GetArrayLength().Should().Be(2);
        night.GetProperty("recorded").GetDouble().Should().Be(1);

        (await visitor.GetAsync(Night(station.Id, 3))).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        var older = await owner.GetFromJsonAsync<JsonElement>(Night(station.Id, 3));
        older.GetProperty("nights").GetArrayLength().Should().Be(3);
        older.GetProperty("night").GetProperty("passes").GetArrayLength().Should().Be(0);
        (await owner.GetFromJsonAsync<JsonElement>(Night(station.Id, 1))).GetProperty("night").ValueKind.Should().Be(JsonValueKind.Null, "it ends today, which is not saved");
        (await owner.GetAsync(Night(station.Id, 70))).StatusCode.Should().Be(HttpStatusCode.Forbidden);

        // A point of one's own, at the same place: computed here, and the same figures.
        var added = await owner.PostAsJsonAsync("/api/points/admin", new { name = "Home", lat = station.Lat, lon = station.Lon });
        var home  = (await added.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
        var own   = await owner.GetFromJsonAsync<JsonElement>(Night(home));
        own.GetProperty("nights").GetArrayLength().Should().Be(1);
        own.GetProperty("night").GetProperty("passes").GetArrayLength().Should().Be(2);
        (await visitor.GetAsync(Night(home))).StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task SavedNoise_IsRead_AndAnUnreadableOneIsComputedAgain()
    {
        using var history = new History([Fly(Midnight(1) + 43200, -27, 26.1, 2500, 2500)]);
        var client  = history.Api.CreateClient();
        var points  = history.Api.Services.GetRequiredService<PointsDataService>();
        var store   = history.Api.Services.GetRequiredService<INoiseDayStore>();
        var both    = points.VisibleTo(null).Where(p => p.Enabled).Take(2).ToList();
        var date    = Today.AddDays(-1);
        var marked  = new StationNoise(both[0].Id, "old name", Midnight(1), Midnight(0), [new NoiseRun(5, [77.7])], [],
            NoiseIndicatorService.Compute(both[0].Id, new ActiveAirport(), []));
        await store.SaveAsync(points.SeriesOf("EBCI", both[0]), new NoiseDay(date, CosmosTrackStore.Version, [], null, 0), PastNoiseService.Pack(marked), default);
        await store.SaveAsync(points.SeriesOf("EBCI", both[1]), new NoiseDay(date, CosmosTrackStore.Version, [], null, 0), [1, 2, 3], default);

        string Noise(string id) => $"/api/history/points/{id}/noise?from={Midnight(1)}&to={Midnight(0)}";
        var read = await client.GetFromJsonAsync<JsonElement>(Noise(both[0].Id));
        read.GetProperty("runs")[0].GetProperty("lp_dB")[0].GetDouble().Should().Be(77.7);
        read.GetProperty("pointName").GetString().Should().Be(both[0].Name);
        (await client.GetAsync(Noise(both[1].Id))).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    /// <summary>The agent has no database: it computes for the stations as the site gives them, under the same names.</summary>
    [Fact]
    public async Task StationsOfTheSite_AreTheSameForTheAgent()
    {
        using var api = new ApiFactory("Development");
        var admin = await api.SignInAsync("admin", "Admin123!");
        (await admin.PostAsJsonAsync("/api/points/admin", new { id = "NEW-1", name = "New", lat = Lat + 0.01, lon = Lon, isPublic = true, enabled = true })).EnsureSuccessStatusCode();
        (await admin.PostAsJsonAsync("/api/points/admin", new { name = "Home", lat = Lat, lon = Lon })).EnsureSuccessStatusCode();
        var points = api.Services.GetRequiredService<PointsDataService>();
        var json   = await api.CreateClient().GetStringAsync("/api/points");

        var read = SitePoints.Read(json, Lat, Lon, 40);
        read.Select(p => p.Id).Should().Contain("NEW-1").And.NotContain(id => id.StartsWith("P-"));
        read.Where(p => p.Enabled).Select(p => points.SeriesOf("EBCI", p))
            .Should().BeEquivalentTo(points.VisibleTo(null).Where(p => p.Enabled).Select(p => points.SeriesOf("EBCI", p)));
        SitePoints.Read(json, 40, -3, 40).Should().BeEmpty("the stations of another airport are left out");
    }

    [Fact]
    public void LiveNoise_OfAPrivatePoint_IsRemovedForTheOthers()
    {
        var all = new NoiseTimeline(DateTime.UtcNow, [true], [new("VNT101", [50], []), new("P-1", [60], [])]);
        LiveEndpoints.Seen(all, [new("VNT101", "", 50, 4, true)])!.Points.Select(p => p.PointId).Should().Equal("VNT101");
        LiveEndpoints.Seen(null, []).Should().BeNull();
    }

    [Fact]
    public async Task Noise_FollowsTheSameLimits_AndAGapIsNotSilence()
    {
        using var history = new History([], emptyHour: 12);
        var client = history.Api.CreateClient();
        var gap    = Utc(Today.AddDays(-1)) + 12 * 3600;
        (await client.GetAsync(Noise(gap))).StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await client.GetFromJsonAsync<JsonElement>(Noise(gap - 300))).GetProperty("known").GetArrayLength().Should().Be(300);
        (await client.GetAsync(Noise(Midnight(1) - 1))).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await client.GetAsync($"/api/history/points/VNT101/noise?from={Midnight(1) - 1}&to={Midnight(1) + 60}")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await client.GetAsync($"/api/history/footprint?icao24=4ca24e&at={Midnight(1) - 1}")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        foreach (var wrong in new[] { Noise(gap, 0), Noise(gap, 11), Noise(DateTimeOffset.UtcNow.ToUnixTimeSeconds()), Noise(-5),
                     $"/api/history/points/VNT101/noise?from={Midnight(1)}&to={Midnight(1) + 25 * 3600 + 1}" })
            (await client.GetAsync(wrong)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await client.GetAsync($"/api/history/points/none/noise?from={Midnight(1)}&to={Midnight(1) + 60}")).StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Footprint_IsThatOfTheMomentAsked()
    {
        var noon = Midnight(1) + 43200;
        using var history = new History([Fly(noon, -20, 20, 2500, 2500)]);
        var client = history.Api.CreateClient();
        var answer = await client.GetFromJsonAsync<JsonElement>($"/api/history/footprint?icao24=4CA24E&at={noon + 200}");
        answer.GetProperty("radiiMetersByThresh").GetArrayLength().Should().BePositive();
        (await client.GetAsync($"/api/history/footprint?icao24=4ca24e&at={noon + 900}")).StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    /// <summary>The list of the popup says the same as the passes of each station.</summary>
    [Fact]
    public async Task FlightNoise_IsTheSameAsAtEachStation()
    {
        var noon = Midnight(1) + 43200;
        // Another flight of the same aircraft an hour later must stay out of it.
        using var history = new History([Fly(noon, -20, 20, 2500, 2500), Fly(noon + 3600, -20, 20, 2500, 2500), Fly(Midnight(2) + 43200, -20, 20, 2500, 2500)]);
        var client = history.Api.CreateClient();
        string Flight(long start) => $"/api/history/flight/noise?icao24=4CA24E&start={start}";

        var heard = (await client.GetFromJsonAsync<JsonElement>(Flight(noon))).EnumerateArray().ToList();
        heard.Should().NotBeEmpty();
        heard.Select(h => h.GetProperty("startUtc").GetInt64()).Should().BeInAscendingOrder().And.OnlyContain(t => t >= noon - 300 && t < noon + 1800);
        foreach (var h in heard.Take(3))
        {
            var station = await client.GetFromJsonAsync<JsonElement>($"/api/history/points/{h.GetProperty("pointId").GetString()}/noise?from={noon - 300}&to={noon + 1800}");
            var pass = station.GetProperty("levels").GetProperty("passes").EnumerateArray().Should().ContainSingle().Subject;
            h.GetProperty("lmax_dB").GetDouble().Should().Be(pass.GetProperty("lmax_dB").GetDouble());
            h.GetProperty("sel_dB").GetDouble().Should().Be(pass.GetProperty("sel_dB").GetDouble());
        }
        (await client.GetAsync(Flight(noon + 1))).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await client.GetAsync(Flight(Midnight(2) + 43200))).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    /// <summary>The noise has the takeoff roll, and nothing for an aircraft that taxies.</summary>
    [Fact]
    public async Task Departure_ComesFromAStand_AndOnlyItsRollIsHeard()
    {
        var noon = Midnight(1) + 43200;
        // Runway 24, first heard above its far end without speed nor track, as in the archives
        var climb = Enumerable.Range(0, 60).Select(i => new TracePoint(noon + i * 5, 50.4552 - i * 0.00158, 4.4367 - i * 0.00545,
            1100 + i * 200, null, i == 0 ? null : 165, i == 0 ? null : 245.6, i == 0 ? null : 2400));
        using var history = new History([climb]);
        var track  = (await history.Api.CreateClient().GetFromJsonAsync<JsonElement>(Tracks(noon, noon + 7200))).GetProperty("tracks")[0];
        track.GetProperty("kind").GetString().Should().Be("Departure");
        var before  = track.GetProperty("before").EnumerateArray().ToList();
        var takeoff = track.GetProperty("takeoffS").GetDouble();
        before.Select(p => p[0].GetDouble()).Should().BeInAscendingOrder();
        takeoff.Should().BeInRange(-40, -3);
        before[0][0].GetDouble().Should().BeLessThan(takeoff - 100, "it taxies first");

        var services = history.Api.Services;
        var airport  = services.GetRequiredService<Airports>().Current;
        var period   = await services.GetRequiredService<TrackHistoryService>().ReadAsync(airport, noon - 60, noon + 600, default);
        var traffic  = services.GetRequiredService<PastTrafficService>();
        var flight   = traffic.Of(period.Tracks[0], period.Weather);
        AircraftState? At(double s) => traffic.At(flight, DateTime.UnixEpoch.AddSeconds(noon + s));
        At(takeoff - 10).Should().Match<AircraftState>(a => a.TakeoffRoll && a.Velocity > 50);
        At(takeoff - 90).Should().BeNull("it taxies");
        At(20)!.Latitude.Should().BeApproximately(50.4552 - 4 * 0.00158, 2e-6, "the noise uses the positions as received");
    }

    /// <summary>The receivers lose an arrival before the runway: the rest is estimated, and said to be.</summary>
    [Theory]
    [InlineData(-700, 1200, true)]
    [InlineData(-700, 3000, false)]      // too high to know where it went
    [InlineData(null, 1200, true)]       // no descent rate: the usual slope
    public async Task Arrival_GoesDownToTheRunway_ThenToAStand(int? rateFtMin, int lastFt, bool completed)
    {
        var noon = Midnight(1) + 43200;
        using var history = new History([Fly(noon, -39, -4, 9000, lastFt).Select(p => p with { VerticalRateFtMin = rateFtMin })]);
        var track = (await history.Api.CreateClient().GetFromJsonAsync<JsonElement>(Tracks(noon, noon + 7200))).GetProperty("tracks")[0];
        track.GetProperty("before").GetArrayLength().Should().Be(0);
        var after = track.GetProperty("after").EnumerateArray().ToList();
        after.Any().Should().Be(completed);
        if (!completed) return;
        after[^1][8].GetDouble().Should().BeApproximately(ElevationM, 8, "it ends on the ground");
        var landing = track.GetProperty("landingS").GetDouble();
        landing.Should().BeInRange(620, 680);
        after[^1][0].GetDouble().Should().BeInRange(landing + 60, landing + 900, "it brakes, then taxies");
        after.Select(p => p[0].GetDouble()).Should().BeInAscendingOrder();
        after.First(p => p[0].GetDouble() == landing)[5].GetDouble().Should().BeApproximately(180.5, 1);
        track.GetProperty("takeoffS").ValueKind.Should().Be(JsonValueKind.Null);
        after[^1][2].GetDouble().Should().BeGreaterThan(track.GetProperty("points")[59][2].GetDouble());
    }

    [Theory]
    [InlineData("EBCI 221020Z 20007KT 2000 -DZRA SCT005 BKN007 06/05 Q1005 TEMPO 1600", 6.0, 93.0, 1005.0)]
    [InlineData("EBCI 010320Z 05004KT CAVOK M03/M10 Q1031 NOSIG", -3.0, 58.0, 1031.0)]
    [InlineData("EBCI 010320Z NIL", null, null, null)]
    public void PastWeather_IsReadFromTheReport(string metar, double? temperature, double? humidity, double? pressure)
    {
        var weather = Services.PastWeather.Read(metar);
        weather.Temperature_C.Should().Be(temperature);
        weather.Qnh_hPa.Should().Be(pressure);
        if (humidity is { } h) weather.RelativeHumidity_pct.Should().BeApproximately(h, 2); else weather.RelativeHumidity_pct.Should().BeNull();
    }

    [Theory]
    [InlineData("EBCI 221020Z 20007KT 2000 -DZRA SCT005 BKN007 06/05 Q1005 TEMPO 1600 +SN OVC001", 200.0, 7.0, null, "1.24", "light drizzle", "SCT005 BKN007", "IFR", "rain")]
    [InlineData("EBCI 010320Z AUTO 24018G32KT 210V270 9999 FEW020 BKN045 M03/M10 Q1031 NOSIG", 240.0, 18.0, 32.0, "6+", "Overcast", "FEW020 BKN045", "VFR", "cloud")]
    [InlineData("EBCI 010320Z VRB02KT CAVOK 21/10 Q1020", null, 2.0, null, "6+", "Clear sky", "CAVOK", "VFR", "sun")]
    [InlineData("EBCI 010320Z 00000KT 0150 R24/0600N FZFG VV001 M01/M01 Q1031", 0.0, 0.0, null, "0.09", "freezing fog", "VV001", "LIFR", "fog")]
    [InlineData("EBCI 010320Z 25005KT //// 10/08 Q1012", 250.0, 5.0, null, null, null, null, null, null)]
    public void PastWeather_HasAllThatTheReportSays(
        string metar, double? from, double? knots, double? gusts, string? miles, string? label, string? clouds, string? category, string? icon)
    {
        var at = new DateTime(2026, 12, 1, 3, 20, 0, DateTimeKind.Utc);
        var o  = Services.PastWeather.Observe("EBCI", new WeatherReport(at, metar));
        (o.Wdir, o.Wspd, o.Wgst, o.VisibRaw, o.WeatherLabel, o.Clouds, o.FlightCategory, o.WeatherIcon)
            .Should().Be((from, knots, gusts, miles, label, clouds, category, icon));
        (o.IcaoId, o.RawOb, o.ObservedAtUtc).Should().Be(("EBCI", metar, new DateTimeOffset(at)));
        o.WdirVariable.Should().Be(metar.Contains("VRB"));
    }

    [Fact]
    public async Task Tracks_ComeWithTheWeatherOfTheirDay()
    {
        var noon = Utc(Today.AddDays(-1)) + 12 * 3600;
        using var history = new History([]);
        var answer  = await history.Api.CreateClient().GetFromJsonAsync<JsonElement>(Tracks(noon, noon + 3600));
        var weather = answer.GetProperty("weather").EnumerateArray().Should().ContainSingle().Subject;
        weather.GetProperty("altim").GetDouble().Should().Be(1018);
        weather.GetProperty("observedAtUtc").GetDateTimeOffset().ToUnixTimeSeconds().Should().Be(noon + 20 * 60);
    }

    [Fact]
    public async Task WithoutHistory_TheServerSaysSo()
    {
        using var api = new ApiFactory("Development", ("TrackHistory:CosmosEndpoint", ""));
        (await api.CreateClient().GetAsync("/api/history/days")).StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
    }

    [Fact]
    public async Task Answer_IsCompressed()
    {
        using var history = new History([Fly(Midnight(1) + 43200, -39, -1, 9000, 900)]);
        var request = new HttpRequestMessage(HttpMethod.Get, Tracks(Midnight(1), Midnight(0)));
        request.Headers.AcceptEncoding.ParseAdd("gzip");
        (await history.Api.CreateClient().SendAsync(request)).Content.Headers.ContentEncoding.Should().Equal("gzip");
    }
}

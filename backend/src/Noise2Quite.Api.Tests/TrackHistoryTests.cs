using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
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
    public void Simplify_KeepsTheTurns_AndDropsTheStraightPoints()
    {
        var turn = Fly(0, 0, 10, 0, 0).Concat(Enumerable.Range(1, 50).Select(i =>
            new TracePoint(600 + i, Lat + i * 0.001, Lon + 10 / 70.9, 0, null, null, null, null))).ToList();
        TrackPoints.Simplify(turn, 15).Should().HaveCount(3);
    }

    // ── Read by the API ───────────────────────────────────────────────────────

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

        public History(IEnumerable<TracePoint>[] flights, Func<DateOnly, bool>? saved = null, int emptyHour = -1, string? callsign = null)
        {
            var points = flights.SelectMany(f => f).OrderBy(p => p.Utc).ToList();
            for (var back = 0; back <= 32; back++)
            {
                var day = Today.AddDays(-back);
                if (saved?.Invoke(day) == false) continue;
                var tracks = Find(points.Where(p => p.Utc >= Utc(day) && p.Utc < Utc(day) + 86400));
                tracks.ForEach(t => t.Callsign = callsign);
                new FolderTrackStore(_folder).SaveAsync(new TrackDay("EBCI", day, "test",
                    Enumerable.Range(0, 24).Select(h => h == emptyHour ? 0 : 360).ToList(),
                    [new WeatherReport(day.ToDateTime(new TimeOnly(12, 20), DateTimeKind.Utc), "EBCI Q1018")], tracks, Missing: 21), default).Wait();
            }
            Api = new ApiFactory("Development", ("TrackHistory:Folder", _folder), ("TrackHistory:CosmosEndpoint", ""));
        }

        public void Dispose() { Api.Dispose(); Directory.Delete(_folder, recursive: true); }
    }

    private static string Tracks(long from, long to) => $"/api/history/tracks?from={from}&to={to}";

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

    [Fact]
    public async Task Account_Sees30Days_AndNothingOlder()
    {
        using var history = new History([]);
        var client = await history.Api.SignInAsync("admin", "Admin123!");
        (await client.GetFromJsonAsync<JsonElement>("/api/history/days")).GetProperty("days").GetArrayLength().Should().Be(30);
        (await client.GetAsync(Tracks(Midnight(30), Midnight(29)))).StatusCode.Should().Be(HttpStatusCode.OK);
        (await client.GetAsync(Tracks(Midnight(30) - 1, Midnight(29)))).StatusCode.Should().Be(HttpStatusCode.Forbidden);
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

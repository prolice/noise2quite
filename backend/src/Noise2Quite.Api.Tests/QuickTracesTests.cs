using System.Collections.Concurrent;
using System.IO.Compression;
using System.Net;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.Logging;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Tests;

/// <summary>A day read just after midnight with the API of adsb.lol, without its archive.</summary>
public sealed class QuickTracesTests : IDisposable
{
    private static readonly TrackedAirport Here = new("EBCI", 50.4592, 4.4525, 187), Brussels = new("EBBR", 50.9014, 4.4844, 56),
        Liege = new("EBLG", 50.6374, 5.4432, 201), Nice = new("LFMN", 43.6584, 7.2159, 4);
    private static readonly TrackArea Area = new();
    private static readonly DateOnly Day = new(2026, 12, 22);
    private static readonly DateTime Midnight = new(2026, 12, 22, 0, 0, 0, DateTimeKind.Utc);
    private readonly string _folder = Directory.CreateTempSubdirectory("looks").FullName;
    public void Dispose() => Directory.Delete(_folder, recursive: true);

    /// <summary>In from the west at 180 kt, down to the runway: 0.5° of longitude, 35 km, in 380 s.</summary>
    private sealed record Flight(string Id, double StartS, double FromFt = 9000, double ToFt = 900, double Seconds = 380)
    {
        public double? At(double s) => s < StartS || s > StartS + Seconds ? null : (s - StartS) / Seconds;
        public (double Lat, double Lon, double Ft) Place(double at) => (Here.Lat, Here.Lon - 0.5 * (1 - at), FromFt + (ToFt - FromFt) * at);
    }

    /// <summary>adsb.lol, GitHub without any archive, and the weather reports.</summary>
    private sealed class Sky(params Flight[] flights)
    {
        public double Now;                                       // seconds after the midnight that starts the day
        public int Left = 1000;
        public HashSet<string> WithoutTrace { get; } = [];
        /// <summary>The whole traces stop here: what came later is only in the recent ones.</summary>
        public double WholeUntil = double.MaxValue;
        public string LastReport = "2350";
        public ConcurrentQueue<HttpStatusCode> Refusals { get; } = new();
        public List<string> Keys { get; } = [];
        public int Archives;

        public FakeWeb Web() => new(r =>
        {
            var path = r.RequestUri!.AbsolutePath;
            if (r.RequestUri.Host.Contains("github")) { Archives++; return new HttpResponseMessage(HttpStatusCode.NotFound); }
            if (r.RequestUri.Host.Contains("mesonet")) return FakeWeb.Json(string.Join('\n', new[] { "0020", LastReport }.Select(t => $"EBCI,2026-12-22 {t[..2]}:{t[2..]},EBCI 22{t}Z 06005KT 9999 Q1018")));
            r.RequestUri.Host.Should().Be("api.adsb.lol");
            Keys.Add(r.Headers.GetValues("x-api-key").Single());
            if (Refusals.TryDequeue(out var refusal)) return new HttpResponseMessage(refusal) { Headers = { { "Retry-After", "0" } } };
            var answer = path.StartsWith("/v2/point/") ? Point() : Trace(path.Split('/')[^1], path.Contains("/recent/"));
            answer.Headers.Add("x-ratelimit-remaining", $"{--Left}");
            return answer;
        });

        private HttpResponseMessage Point() => FakeWeb.Json(JsonSerializer.Serialize(new
        {
            now = (new DateTimeOffset(Midnight).ToUnixTimeSeconds() + Now) * 1000,
            ac = flights.Where(f => f.At(Now) is not null).Select(f => (f.Id, P: f.Place(f.At(Now)!.Value)))
                .Select(f => (object)new { hex = f.Id, lat = f.P.Lat, lon = f.P.Lon, alt_baro = (int)f.P.Ft, gs = 180.0, baro_rate = -1200, seen_pos = 1.0 })
                .Append(new { hex = "44ffff", lat = Here.Lat, lon = Here.Lon, alt_baro = "ground" })
                .Append(new { hex = "~45ffff", lat = Here.Lat, lon = Here.Lon, alt_baro = 1000 })
                // Somebody always flies somewhere: otherwise the source would be out of order.
                .Append(new { hex = "46ffff", lat = Here.Lat + 1.5, lon = Here.Lon, alt_baro = 38000, gs = 450.0 }),
        }));

        private HttpResponseMessage Trace(string id, bool recent)
        {
            var mine = flights.Where(f => f.Id == id).ToList();
            if (mine.Count == 0 || WithoutTrace.Contains(id)) return new HttpResponseMessage(HttpStatusCode.NotFound);
            using var zipped = new MemoryStream();
            using (var zip = new GZipStream(zipped, CompressionLevel.Fastest))
                JsonSerializer.Serialize(zip, new
                {
                    icao = id, t = "B738", r = "EI-ABC", timestamp = (double)new DateTimeOffset(Midnight).ToUnixTimeSeconds(),
                    trace = mine.SelectMany(f => Enumerable.Range(0, (int)f.Seconds / 5 + 1).Select(i => i * 5 / f.Seconds).Select((at, i) => new object?[]
                        { f.StartS + i * 5, f.Place(at).Lat, f.Place(at).Lon, (int)f.Place(at).Ft, 180.0, 90.0, 0, -1200, i == 0 ? new { flight = "RYR92VY " } : null, "adsb_icao", null, null, null, null })).Where(p => recent ? (double)p[0]! > 86400 - 300 : (double)p[0]! <= WholeUntil),
                });
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(zipped.ToArray()) };
        }
    }

    private sealed class Clock(DateTime utc) : TimeProvider { public override DateTimeOffset GetUtcNow() => utc; }
    private sealed class Store : ITrackStore
    {
        public List<TrackDay> Saved { get; } = [];
        public Task<bool> HasAsync(string airport, DateOnly day, CancellationToken ct) => Task.FromResult(Saved.Any(d => d.Airport == airport && d.Day == day));
        public Task SaveAsync(TrackDay day, CancellationToken ct) { Saved.Add(day); return Task.CompletedTask; }
    }
    private sealed class Lines : ILogger
    {
        public List<string> All { get; } = [];
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel level) => true;
        public void Log<TState>(LogLevel level, EventId id, TState state, Exception? error, Func<TState, Exception?, string> format) => All.Add(format(state, error));
    }

    private AdsbLolApi Api(FakeWeb web) => new(web.CreateClient(""), "a-key") { RetryDelay = TimeSpan.Zero };

    /// <summary>Every five minutes from midnight to midnight, as the agent does, but for a hole.</summary>
    private async Task WatchAsync(Sky sky, AdsbLolApi api, double holeFromS = -1, double holeToS = -1)
    {
        var watcher = new SkyWatcher(api, new FolderLookStore(_folder), Area, _ => Task.FromResult<IReadOnlyList<TrackedAirport>>([Here]));
        for (sky.Now = 1; sky.Now < 86400 + 600; sky.Now += 300)
            if (sky.Now < holeFromS || sky.Now > holeToS) await watcher.LookAsync(default);
    }

    /// <summary>The night run at 00:15, or later.</summary>
    private async Task<(Store Store, List<string> Journal)> NightAsync(AdsbLolApi api, FakeWeb web, int minutes = 15, bool again = false)
    {
        var (store, log) = (new Store(), new Lines());
        var quick = new QuickTraces(api, new FolderLookStore(_folder), Area, log, new Clock(Midnight.AddDays(1).AddMinutes(minutes))) { Pause = TimeSpan.Zero };
        await new TrackRecorder(web.CreateClient(""), log, Here, Area) { Quick = quick, RetryDelay = TimeSpan.Zero }.SaveAsync(store, [Here], [Day], again, null, default);
        return (store, log.All);
    }

    private static Sky Usual() => new(new("4ca001", 36000), new("4ca002", 50100), new("4ca001", 70000), new("4ca003", 60000, 38000, 38000), new("4ca004", 86400 - 200));

    [Fact]
    public async Task ADayThatHasJustEnded_IsSavedWithoutItsArchive()
    {
        var sky = Usual();
        var (web, used) = (sky.Web(), 0);
        var api = Api(web);
        await WatchAsync(sky, api);
        used = sky.Left;
        var (store, journal) = await NightAsync(api, web);

        var day = store.Saved.Should().ContainSingle().Subject;
        day.Tracks.Select(t => t.Icao24).Should().Equal("4ca001", "4ca002", "4ca001", "4ca004");
        day.Tracks[0].Callsign.Should().Be("RYR92VY");
        day.Tracks[0].Kind.Should().Be(TrackKind.Arrival);
        // In the air at midnight: the rest belongs to the next day.
        day.Tracks[3].EndUtc.Should().BeLessThanOrEqualTo(new DateTimeOffset(Midnight.AddDays(1)).ToUnixTimeSeconds());
        (day.Source, day.Missing, day.Rebuilt).Should().Be(("api.adsb.lol", 0, 0));
        day.Snapshots.Should().HaveCount(24).And.OnlyContain(n => n >= 180, "no hour is a gap");
        sky.Archives.Should().Be(0);
        sky.Keys.Should().OnlyContain(k => k == "a-key");
        (used - sky.Left).Should().Be(3, "the one that flew over at 38 000 ft is not asked for");
        journal.Should().Contain("[Tracks] EBCI 2026-12-22: 4 passages of 3 aircraft, from the API of adsb.lol; 0 aircraft missing.");
    }

    [Theory]
    [InlineData("hole", "nobody looked at the sky for 35 minutes")]
    [InlineData("traces", "aircraft lack their flight in the API")]
    [InlineData("weather", "the weather of the evening is not there yet")]
    [InlineData("quota", "traces to read, but only 1 requests left today")]
    [InlineData("refused", "the API of adsb.lol did not answer (HTTP 403)")]
    [InlineData("late", null)]
    public async Task ADayWithSomethingMissing_WaitsForItsArchive(string what, string? said)
    {
        var sky = Usual();
        var web = sky.Web();
        var api = Api(web);
        await WatchAsync(sky, api, what == "hole" ? 40000 : -1, what == "hole" ? 42000 : -1);
        if (what == "traces") sky.WithoutTrace.UnionWith(["4ca001"]);
        if (what == "weather") sky.LastReport = "1950";
        if (what == "quota") sky.Left = 2;
        if (what == "refused") sky.Refusals.Enqueue(HttpStatusCode.Forbidden);
        var (store, journal) = await NightAsync(api, web, what == "late" ? 270 : 15);
        store.Saved.Should().BeEmpty();
        sky.Archives.Should().BePositive();
        if (said is not null) journal.Should().Contain(l => l.Contains(said) && l.EndsWith("so the archive is used."));
    }

    [Fact]
    public async Task ARefusalThatDoesNotLast_IsTriedAgain_AndOneAircraftInThirtyIsNotTheDay()
    {
        var sky = new Sky([.. Enumerable.Range(1, 30).Select(i => new Flight($"4ca0{i:00}", 2000 * i))]);
        var web = sky.Web();
        var api = Api(web);
        await WatchAsync(sky, api);
        sky.WithoutTrace.Add("4ca002");
        foreach (var refusal in new[] { HttpStatusCode.TooManyRequests, HttpStatusCode.BadGateway }) sky.Refusals.Enqueue(refusal);
        (await NightAsync(api, web)).Store.Saved.Should().ContainSingle().Which.Missing.Should().Be(1);
    }

    /// <summary>As 4ca24f on 1 January 2027: a quarter of an hour after its landing, the whole trace still lacked it.</summary>
    [Fact]
    public async Task ALandingJustBeforeMidnight_IsCompletedWithTheRecentTrace()
    {
        var sky = new Sky(new("4ca001", 36000), new("4ca002", 86400 - 500));
        var web = sky.Web();
        var api = Api(web);
        await WatchAsync(sky, api);
        sky.WholeUntil = 86400 - 250;
        var track = (await NightAsync(api, web)).Store.Saved.Single().Tracks[^1];
        (track.Icao24, track.Kind, track.PointCount).Should().Be(("4ca002", TrackKind.Arrival, 77), "each point is there, once");
        web.Calls.Count(u => u.AbsolutePath.Contains("/recent/")).Should().Be(1, "the other one ended long ago");
    }

    /// <summary>Asked by an administrator: what the archive has can be more.</summary>
    [Fact]
    public async Task FlightsReadAgain_ComeFromTheArchive()
    {
        var sky = Usual();
        var web = sky.Web();
        var api = Api(web);
        await WatchAsync(sky, api);
        (await NightAsync(api, web, again: true)).Store.Saved.Should().BeEmpty();
        sky.Archives.Should().BePositive();
    }

    [Fact]
    public async Task AnEmptySky_IsAFailureOfTheSource()
    {
        var web = new FakeWeb(_ => FakeWeb.Json("""{"now":1798000000000,"ac":[]}"""));
        var watcher = new SkyWatcher(Api(web), new FolderLookStore(_folder), Area, _ => Task.FromResult<IReadOnlyList<TrackedAirport>>([Here]));
        (await watcher.LookAsync(default)).Should().BeNull();
        (await new FolderLookStore(_folder).LastAsync(default)).Should().BeNull();
    }

    /// <summary>A free key is enough for one region; the airports of the others wait for the archive.</summary>
    [Theory]
    [InlineData(1000, 1, new[] { "EBBR", "EBCI", "EBLG" })]
    [InlineData(6000, 2, new[] { "EBBR", "EBCI", "EBLG", "LFMN" })]
    public async Task AsManyRegionsAsTheKeyAllows(int perDay, int requests, string[] followed)
    {
        Looks.Circles([Here, Brussels, Liege, Nice], Area).Select(c => c.Airports.Count).Should().Equal(3, 1);
        Looks.Circles([Here, Brussels, Liege], Area).Should().ContainSingle().Which.RadiusNm.Should().BeInRange(120, 250);

        var sky = Usual();
        var web = sky.Web();
        var watcher = new SkyWatcher(Api(web), new FolderLookStore(_folder), Area, _ => Task.FromResult<IReadOnlyList<TrackedAirport>>([Here, Brussels, Liege, Nice]), perDay);
        (await watcher.LookAsync(default))!.Airports.Keys.Should().BeEquivalentTo(followed);
        web.Calls.Should().HaveCount(requests);
    }

    [Fact]
    public void AnAircraft_IsAskedFor_OnlyWhenItMayHaveComeNear()
    {
        Look At(int minute, Look? before, params SeenAircraft[] seen) => Looks.Of(Midnight.AddMinutes(minute), before, seen, [Here], Area);
        SeenAircraft Plane(double kmEast, double ft, double? rate = 0) => new("4ca001", Here.Lat, Here.Lon + kmEast / 70.8, ft, 300, rate);
        bool Read(Look look) => look.Airports["EBCI"].ToRead.Count > 0;

        Read(At(0, null, Plane(10, 3000))).Should().BeTrue();
        Read(At(0, null, Plane(10, 38000))).Should().BeFalse("it flies over, high");
        Read(At(5, null, Plane(70, 14000, 2500))).Should().BeTrue("it may have taken off since");
        Read(At(5, null, Plane(200, 6000))).Should().BeFalse("nobody flies that fast");
        Read(At(5, At(0, null, Plane(-50, 9000)), Plane(50, 9000))).Should().BeTrue("it went through between the two looks");
        Read(At(5, At(0, null, Plane(50, 9000)), Plane(90, 9000))).Should().BeFalse("it was already away");
        Read(At(5, At(0, null, Plane(-50, 30000)), Plane(50, 30000))).Should().BeFalse();
        At(0, null, Plane(29.5, 3000)).Airports["EBCI"].Near.Should().BeEmpty("too close to the limit to be sure");
    }

    [Fact]
    public void AHole_IsTheLongestTimeWithoutALook_FromMidnightToMidnight()
    {
        Look At(double minutes) => new(Midnight.AddMinutes(minutes), new Dictionary<string, SeenNear> { ["EBCI"] = new([], []) }, []);
        var whole = Enumerable.Range(0, 289).Select(i => At(i * 5)).ToList();
        Looks.Hole(Day, "EBCI", whole).Should().Be(TimeSpan.FromMinutes(5));
        Looks.Hole(Day, "EBCI", whole.Skip(6)).Should().Be(TimeSpan.FromMinutes(30));
        Looks.Hole(Day, "EBCI", whole.SkipLast(4)).Should().Be(TimeSpan.FromMinutes(20));
        Looks.Hole(Day, "EBLG", whole).Should().Be(TimeSpan.FromDays(1));
    }

    /// <summary>The documents of the database can be read back.</summary>
    [Fact]
    public void ALook_KeepsItsNamesInTheDatabase()
    {
        var look = new Look(Midnight, new Dictionary<string, SeenNear> { ["EBCI"] = new(["4ca001"], ["4ca001"]) }, [new("4ca001", 50, 4, 3000, 180, null)]);
        var json = CosmosTrackStore.ClientOptions.UseSystemTextJsonSerializerWithOptions;
        var text = JsonSerializer.Serialize(new CosmosLookStore.LookDocument("last", "looks", look, 5), json);
        text.Should().Contain("\"EBCI\"").And.Contain("\"day\":\"looks\"").And.Contain("\"ttl\":5");
        JsonSerializer.Deserialize<CosmosLookStore.LookDocument>(text, json)!.Look.Should().BeEquivalentTo(look);
    }
}

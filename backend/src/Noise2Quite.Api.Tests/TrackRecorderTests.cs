using System.Buffers.Binary;
using System.IO.Compression;
using System.Net;
using System.Text;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Tests;

/// <summary>The daily agent, on a small archive built like the ones of adsb.lol.</summary>
public class TrackRecorderTests
{
    private const double Lat = 50.4592, Lon = 4.4525;
    private static readonly DateOnly Day = new(2026, 12, 22);
    private static readonly double Midnight = new DateTimeOffset(2026, 12, 22, 0, 0, 0, TimeSpan.Zero).ToUnixTimeSeconds();
    private const string Weather = "station,valid,metar\nEBCI,2026-12-22 00:20,EBCI 220020Z 06005KT 3500 BR NSC M01/M01 Q1018 NOSIG\n";

    private static byte[] Zip(byte[] data)
    {
        using var buffer = new MemoryStream();
        using (var zip = new GZipStream(buffer, CompressionLevel.Fastest)) zip.Write(data);
        return buffer.ToArray();
    }

    /// <summary>An approach from the west, in steps of 5 s.</summary>
    private static byte[] Trace(string icao24, int fromFt, int toFt) => Zip(JsonSerializer.SerializeToUtf8Bytes(new
    {
        icao = icao24, r = "EI-ABC", t = "B738", timestamp = Midnight,
        trace = Enumerable.Range(0, 120).Select(i => i / 119.0).Select((x, i) => new object?[]
            { 36000.0 + i * 5, Lat, Lon - 0.8 * (1 - x), (int)(fromFt + (toFt - fromFt) * x), 180.0, 90.0, 0, -700,
              i == 0 ? new { flight = "RYR92VY " } : null, "adsb_icao", null, null, null, null }),
    }));

    private static byte[] Entry(uint address, int lat, int lon, short level)
    {
        var e = new byte[16];
        BinaryPrimitives.WriteUInt32LittleEndian(e, address);
        BinaryPrimitives.WriteInt32LittleEndian(e.AsSpan(4), lat);
        BinaryPrimitives.WriteInt32LittleEndian(e.AsSpan(8), lon);
        BinaryPrimitives.WriteInt16LittleEndian(e.AsSpan(12), level);
        return e;
    }

    private static byte[] HeatmapAt(int hour, params (uint Address, double Lat, double Lon, int Ft)[] aircraft)
    {
        var ms = (long)((Midnight + hour * 3600) * 1000);
        return Zip([.. Entry(0x0e7f7c9d, (int)(ms >> 32), unchecked((int)(ms & 0xffffffff)), 0),
            .. Entry(0x4ca24e, 1 << 30, 0, 0),                    // a callsign, not a position
            .. aircraft.SelectMany(a => Entry(a.Address, (int)Math.Round(a.Lat * 1e6), (int)Math.Round(a.Lon * 1e6), (short)(a.Ft / 25)))]);
    }

    private static byte[] Tar(params (string Name, byte[] Data)[] files)
    {
        using var tar = new MemoryStream();
        foreach (var (name, data) in files)
        {
            var header = new byte[512];
            Encoding.ASCII.GetBytes(name).CopyTo(header, 0);
            Encoding.ASCII.GetBytes(Convert.ToString(data.Length, 8).PadLeft(11, '0')).CopyTo(header, 124);
            "ustar"u8.CopyTo(header.AsSpan(257));
            header.AsSpan(148, 8).Fill((byte)' ');
            Encoding.ASCII.GetBytes(Convert.ToString(header.Sum(b => b), 8).PadLeft(6, '0') + "\0 ").CopyTo(header, 148);
            tar.Write(header);
            tar.Write(data);
            tar.Write(new byte[(512 - data.Length % 512) % 512]);
        }
        return tar.ToArray();
    }

    private static readonly byte[] Archive = Tar([("README.txt", "hello"u8.ToArray()), .. Traces, .. Heatmaps]);

    private static (string, byte[])[] Traces =>
    [
        ("traces/4e/trace_full_4ca24e.json", Trace("4ca24e", 9000, 900)),
        ("traces/00/trace_full_4d0000.json", Trace("4d0000", 38000, 38000)),
        ("traces/01/trace_full_4d0001.json", Trace("4d0001", 12000, 12000)),
    ];

    private static (string, byte[])[] Heatmaps =>
    [
        ("heatmap/20.bin.ttf", HeatmapAt(10, (0x4ca24e, Lat, Lon - 0.1, 2000), (0x4d0000, Lat, Lon, 38000),
            (0x4d0001, Lat, Lon, 12000), (0x4d0002, 48, 2, 3000), (0x14d0003, Lat, Lon, 2000))),
        ("heatmap/21.bin.ttf", HeatmapAt(11)),
    ];

    /// <summary>GitHub, with the archive in two parts. A connection gives this many bytes, then ends without an error.</summary>
    private static FakeWeb Web(byte[] archive, int bytesPerConnection = int.MaxValue, string weather = Weather, int busy = 0)
    {
        var cut = archive.Length / 2;
        return new FakeWeb(r =>
        {
            if (r.RequestUri!.Host.Contains("mesonet")) return busy-- > 0 ? new HttpResponseMessage(HttpStatusCode.TooManyRequests) : FakeWeb.Json(weather);
            var part = r.RequestUri.AbsolutePath[^1] switch { 'a' => archive[..cut], 'b' => archive[cut..], _ => [] };
            if (part.Length == 0 || !r.RequestUri.AbsolutePath.Contains("/v2026.12.22-")) return new HttpResponseMessage(HttpStatusCode.NotFound);
            var range = r.Headers.Range!.Ranges.Single();
            var (from, to) = ((int)range.From!, (int)(range.To ?? part.Length - 1));
            var response = new HttpResponseMessage(HttpStatusCode.PartialContent)
                { Content = new ByteArrayContent(part[from..Math.Min(to + 1, (int)Math.Min(part.Length, (long)from + bytesPerConnection))]) };
            response.Content.Headers.ContentRange = new(from, to, part.Length);
            return response;
        });
    }

    private static TrackRecorder Recorder(FakeWeb web, long heatmapBytes = 1_000_000)
        => new(web.CreateClient(""), NullLogger.Instance, new TrackedAirport("EBCI", Lat, Lon, 187), new TrackArea())
            { HeatmapBytes = heatmapBytes, RetryDelay = TimeSpan.Zero };

    private static void ShouldBeComplete(TrackDay? day)
    {
        var track = day!.Tracks.Should().ContainSingle().Subject;
        (track.Icao24, track.Callsign, track.Kind).Should().Be(("4ca24e", "RYR92VY", TrackKind.Arrival));
        TrackPoints.Read(track.Points, track.StartUtc).Should().HaveCount(track.PointCount);
        day.Snapshots.Should().HaveCount(24);
        day.Snapshots.Select((n, hour) => (n, hour)).Where(h => h.n > 0).Select(h => h.hour).Should().Equal(10, 11);
        day.Weather.Should().ContainSingle().Which.Utc.Should().Be(new DateTime(2026, 12, 22, 0, 20, 0, DateTimeKind.Utc));
    }

    [Fact]
    public async Task Archive_GivesTheLowPassagesNearTheAirport() => ShouldBeComplete(await Recorder(Web(Archive)).ReadAsync(Day, default));

    [Fact]
    public async Task ConnectionCutWithoutAnError_LosesNothing()
        => ShouldBeComplete(await Recorder(Web(Archive, bytesPerConnection: 700)).ReadAsync(Day, default));

    [Fact]
    public async Task DownloadThatNeverMoves_Fails()
        => await FluentActions.Awaiting(() => Recorder(Web(Archive, bytesPerConnection: 0)).ReadAsync(Day, default)).Should().ThrowAsync<IOException>();

    [Fact]
    public async Task HeatmapLargerThanExpected_IsReadFromItsStart()
        => ShouldBeComplete(await Recorder(Web(Archive), heatmapBytes: 700).ReadAsync(Day, default));

    [Fact]
    public async Task ArchiveStillBeingPublished_IsLeftForLater()
        => (await Recorder(Web(Tar(("README.txt", [1]), ("traces/4e/trace_full_4ca24e.json", Trace("4ca24e", 9000, 900))))).ReadAsync(Day, default))
            .Should().BeNull();

    /// <summary>As on 18 and 20 December 2026.</summary>
    [Fact]
    public async Task HeatmapBeforeTheTraces_GivesTheSameDay()
    {
        ShouldBeComplete(await Recorder(Web(Tar([("heatmap/", []), .. Heatmaps, .. Traces])), heatmapBytes: 700).ReadAsync(Day, default));
        ShouldBeComplete(await Recorder(Web(Tar([("README.txt", "hello"u8.ToArray()), .. Heatmaps, .. Traces])), heatmapBytes: 700).ReadAsync(Day, default));
    }

    [Fact]
    public async Task ManyAircraftWithoutATrace_IsAnError_NotAnEmptyDay()
    {
        var seen = Enumerable.Range(0, 10).Select(i => (0x4e0000u + (uint)i, Lat, Lon, 2000)).ToArray();
        var archive = Tar([.. Traces, ("heatmap/20.bin.ttf", HeatmapAt(10, seen))]);
        await FluentActions.Awaiting(() => Recorder(Web(archive)).ReadAsync(Day, default)).Should().ThrowAsync<InvalidDataException>();
    }

    /// <summary>As on 18 December 2026: the traces of some aircraft are not in the archive.</summary>
    [Theory]
    [InlineData(29, false)]                                      // 6 of 30 are missing
    [InlineData(19, true)]                                       // 6 of 20
    public async Task SomeAircraftWithoutATrace_AreCounted_UpToAQuarter(int others, bool refused)
    {
        var there = Enumerable.Range(0, others).Select(i => 0x4e0000u + (uint)i).ToArray();
        var seen  = there.Append(0x4ca24eu).Select(a => (a, Lat, Lon, 2000)).ToArray();
        var archive = Tar([.. Traces, .. there.Skip(6).Select(a => ($"traces/{a & 0xff:x2}/trace_full_{a:x6}.json", Trace($"{a:x6}", 38000, 38000))),
            ("heatmap/20.bin.ttf", HeatmapAt(10, seen))]);
        var read = () => Recorder(Web(archive)).ReadAsync(Day, default);
        if (refused) await read.Should().ThrowAsync<InvalidDataException>();
        else (await read())!.Missing.Should().Be(6);
    }

    /// <summary>An aircraft without a trace, in one snapshot after the other on its way to the airport.</summary>
    private static byte[] Approach(uint address, int stepS, int count, double kmAway = 0, int laterS = 0)
    {
        var data = new List<byte>();
        for (var i = 0; i < count; i++)
        {
            var ms = (long)((Midnight + 36000 + laterS + i * stepS) * 1000);
            var at = i * stepS / 400.0;                           // 0.5° in 400 s: 170 kt
            var e  = Entry(address, (int)Math.Round((Lat + kmAway / 111.32) * 1e6), (int)Math.Round((Lon - 0.5 * (1 - at)) * 1e6), (short)((6000 - 5000 * at) / 25));
            BinaryPrimitives.WriteInt16LittleEndian(e.AsSpan(14), 1700);
            var name = Entry(address, 1 << 30, 0, 0);
            Encoding.ASCII.GetBytes("RYR9V   ").CopyTo(name, 8);
            data.AddRange([.. Entry(0x0e7f7c9d, (int)(ms >> 32), unchecked((int)(ms & 0xffffffff)), 0), .. e, .. name]);
        }
        return Zip([.. data]);
    }

    /// <summary>As the 7 airliners of Charleroi on 24 December 2026.</summary>
    [Fact]
    public async Task AircraftWithoutATrace_IsRebuiltFromTheSnapshots()
    {
        var recorder = new TrackRecorder(Web(Tar([.. Traces, .. Heatmaps, ("heatmap/22.bin.ttf", Approach(0x4cadc4, 10, 40))])).CreateClient(""),
            NullLogger.Instance, new TrackedAirport("EBCI", Lat, Lon, 187), new TrackArea())
            { HeatmapBytes = 1_000_000, RetryDelay = TimeSpan.Zero, Registry = id => id == "4cadc4" ? ("B38M", "EI-IGG") : default };
        var day = (await recorder.ReadAsync(Day, default))!;

        day.Missing.Should().Be(0);
        day.Tracks.Single(t => t.Icao24 == "4ca24e").Rebuilt.Should().BeFalse();
        var track = day.Tracks.Single(t => t.Icao24 == "4cadc4");
        (track.Rebuilt, track.Callsign, track.AircraftType, track.Registration, track.Kind).Should().Be((true, "RYR9V", "B38M", "EI-IGG", TrackKind.Arrival));
        var points = TrackPoints.Read(track.Points, track.StartUtc);
        points.Should().HaveCount(40).And.OnlyContain(p => p.SpeedKt == 170 && Math.Abs(p.TrackDeg!.Value - 90) < 0.5);
        points[20].VerticalRateFtMin.Should().BeInRange(-900, -600);
    }

    [Theory]
    [InlineData(10, 0, 0, 1)]
    [InlineData(40, 0, 1, 0)]                                    // too far apart to be trusted
    [InlineData(10, 33, 0, 0)]                                   // looked at, but outside the area: not missing
    public async Task AircraftWithoutATrace_IsMissing_OnlyWhenItCannotBeRebuilt(int stepS, double kmAway, int missing, int rebuilt)
    {
        var day = (await Recorder(Web(Tar([.. Traces, .. Heatmaps, ("heatmap/22.bin.ttf", Approach(0x4cadc4, stepS, 400 / stepS, kmAway))]))).ReadAsync(Day, default))!;
        (day.Missing, day.Rebuilt, day.Tracks.Count(t => t.Rebuilt)).Should().Be((missing, rebuilt, rebuilt));
    }

    /// <summary>As 4d21ec on 24 December 2026: its trace is there, without two of its flights.</summary>
    [Fact]
    public async Task FlightThatTheTraceLacks_IsRebuilt_AndTheOthersAreNotDoubled()
    {
        // The trace covers 10:00:00 to 10:09:55. The snapshots show this flight, and another one an hour later.
        var day = (await Recorder(Web(Tar([("traces/c4/trace_full_4cadc4.json", Trace("4cadc4", 9000, 900)), .. Traces, .. Heatmaps,
            ("heatmap/22.bin.ttf", Approach(0x4cadc4, 10, 40)), ("heatmap/24.bin.ttf", Approach(0x4cadc4, 10, 40, laterS: 3600))]))).ReadAsync(Day, default))!;
        day.Tracks.Where(t => t.Icao24 == "4cadc4").Select(t => t.Rebuilt).Should().Equal(false, true);
    }

    /// <summary>The download is the long part: one is enough for every airport. One without weather does not stop the others.</summary>
    [Fact]
    public async Task SeveralAirports_AreReadInOnePass()
    {
        var (web, store) = (Web(Archive, busy: 2), new Store());
        TrackedAirport here = new("EBCI", Lat, Lon, 187), dry = new("XXXX", Lat, Lon, 187);
        var one  = (await Recorder(Web(Archive)).ReadAsync(Day, default))!;
        var both = (await Recorder(web).ReadAsync(Day, [here, dry], default))!;
        web.Calls.Where(u => u.Host.Contains("mesonet")).Should().HaveCount(3, "it was busy twice")
            .And.OnlyContain(u => u.Query.Contains("station=EBCI&station=XXXX"), "a second request at once is refused");
        both[0].Day!.Tracks.Select(t => (t.Icao24, t.StartUtc, t.Points.Length)).Should().Equal(one.Tracks.Select(t => (t.Icao24, t.StartUtc, t.Points.Length)));
        (both[1].Day, both[1].Error).Should().Match<(TrackDay?, Exception?)>(r => r.Item1 == null && r.Item2 is InvalidDataException);

        await FluentActions.Awaiting(() => Recorder(web).SaveAsync(store, [here, dry], [Day], false, null, default)).Should().ThrowAsync<AggregateException>();
        store.Saved.Should().ContainSingle().Which.Airport.Should().Be("EBCI");
    }

    private sealed class Store : ITrackStore
    {
        public List<TrackDay> Saved { get; } = [];
        public Task<bool> HasAsync(string airport, DateOnly day, CancellationToken ct) => Task.FromResult(Saved.Any(d => d.Day == day));
        public Task SaveAsync(TrackDay day, CancellationToken ct) { Saved.Add(day); return Task.CompletedTask; }
    }

    [Fact]
    public async Task MissingDay_IsSavedOnce_AndUnpublishedOnesAreSkipped()
    {
        var (web, store) = (Web(Archive), new Store());
        for (var i = 0; i < 2; i++) await Recorder(web).SaveAsync(store, Enumerable.Range(-2, 5).Select(Day.AddDays), false, null, default);
        store.Saved.Should().ContainSingle().Which.Day.Should().Be(Day);
        web.Calls.Count(u => u.Host.Contains("mesonet")).Should().Be(1);
    }

    /// <summary>The archives of 31 December 2024 and 2025 were published in the repository of the next year.</summary>
    [Theory]
    [InlineData("2026-12-31", "globe_history_2026", true)]
    [InlineData("2026-12-31", "globe_history_2027", true)]
    [InlineData("2027-01-01", "globe_history_2027", true)]
    [InlineData("2026-12-31", "globe_history_2025", false)]
    [InlineData("2026-12-22", "globe_history_2027", false)]
    public async Task Archive_IsFound_InTheRepositoryOfItsYear_OrOfTheNextOne(string day, string repository, bool found)
    {
        var web = new FakeWeb(r =>
        {
            if (!r.RequestUri!.AbsolutePath.Contains($"/{repository}/") || r.RequestUri.AbsolutePath[^1] != 'a') return new HttpResponseMessage(HttpStatusCode.NotFound);
            var answer = new HttpResponseMessage(HttpStatusCode.PartialContent) { Content = new ByteArrayContent([0]) };
            answer.Content.Headers.ContentRange = new(0, 0, 512);
            return answer;
        });
        var archive = await ReadsbArchive.FindAsync(web.CreateClient(""), NullLogger.Instance, DateOnly.Parse(day), default);
        (archive is not null).Should().Be(found);
        if (found) archive!.Name.Should().Be($"v{day.Replace('-', '.')}-planes-readsb-prod-0");
    }

    [Fact]
    public async Task DayWithoutWeather_FailsBeforeTheDownload_AndIsNotSaved()
    {
        var (web, store) = (Web(Archive, weather: "station,valid,metar\n"), new Store());
        await FluentActions.Awaiting(() => Recorder(web).SaveAsync(store, [Day], false, null, default)).Should().ThrowAsync<AggregateException>();
        store.Saved.Should().BeEmpty();
        web.Calls.Should().HaveCount(4);                         // three looks for parts, one for the weather
    }

    [Theory]
    [InlineData("2026-12-22", "2027-02-02")]
    [InlineData("2026-12-31", "2027-03-02")]      // the first day of January starts in it, in Belgium
    [InlineData("2026-11-30", "2027-02-02")]
    [InlineData("2026-11-29", "2027-01-02")]
    public void SavedDay_IsDeleted_WhenItsMonthIsNoLongerTheLastOne(string day, string end)
    {
        var now = new DateTimeOffset(2026, 12, 23, 0, 0, 0, TimeSpan.Zero);
        new CosmosTrackStore(null!, new Fixed(now)).SecondsToKeep(DateOnly.Parse(day))
            .Should().Be((DateOnly.Parse(end).DayNumber - DateOnly.FromDateTime(now.UtcDateTime).DayNumber) * 86400);
    }

    [Theory]
    [InlineData("2027-01-01", "2026-12-01", 31)]
    [InlineData("2027-01-31", "2026-12-01", 61)]
    [InlineData("2027-03-01", "2027-02-01", 28)]
    public void ThePastKept_IsThisMonthAndTheLastOne(string today, string first, int back)
    {
        KeptDays.First(DateOnly.Parse(today)).Should().Be(DateOnly.Parse(first));
        KeptDays.Back(DateOnly.Parse(today)).Should().Be(back);
        // Every day that can be asked is still there, with the UTC day in which it starts.
        KeptDays.Until(DateOnly.Parse(first).AddDays(-1)).Should().BeAfter(DateOnly.Parse(today).AddDays(1).ToDateTime(TimeOnly.MinValue));
    }

    [Theory]
    [InlineData("2026-12-03", 2, true)]      // saved for 31 days, until the agent 0.11: gone in two days
    [InlineData("2026-12-20", 19, false)]    // not yet: the next runs do it
    [InlineData("2026-11-28", 1, false)]     // its month is over
    public void ADaySavedForThirtyOneDays_IsGivenItsMonth_BeforeItGoes(string day, int daysLeft, bool changed)
    {
        var now = new DateTimeOffset(2027, 1, 1, 4, 30, 0, TimeSpan.Zero);
        KeptDays.EndsTooSoon(DateOnly.Parse(day), now.AddDays(-5).ToUnixTimeSeconds(), (5 + daysLeft) * 86400, new Fixed(now)).Should().Be(changed);
    }

    private sealed class Fixed(DateTimeOffset now) : TimeProvider { public override DateTimeOffset GetUtcNow() => now; }
}

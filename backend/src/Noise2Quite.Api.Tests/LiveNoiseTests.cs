using FluentAssertions;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>The noise of every second is computed once, when a poll arrives.</summary>
public class LiveNoiseTests
{
    private const double Speed = 80;
    private static readonly DateTime T0 = new(2026, 1, 1, 12, 0, 0, DateTimeKind.Utc);
    private static readonly Env Host = new();
    private static readonly ResourcePathResolver Files = new(Host);
    private static readonly AircraftRegistryService Aircraft = new(Files, NullLogger<AircraftRegistryService>.Instance);
    private static readonly NoiseDataService Certified = new(NullLogger<NoiseDataService>.Instance, Files);

    private readonly TrajectoryStoreService _store;
    private readonly TrafficBufferService   _buffer;
    private readonly NoiseHistoryService    _history = new(NullLogger<NoiseHistoryService>.Instance);
    private readonly LiveNoiseService       _live;
    private readonly RawPresenceService     _presence = new(NullLogger<RawPresenceService>.Instance);

    public LiveNoiseTests()
    {
        var poller = Options.Create(new TrafficPollerOptions { DelaySeconds = 60, PollIntervalSeconds = 30 });
        var filter = Options.Create(new OutlierFilterOptions());
        var interpolator = new TrajectoryInterpolationService();
        _store  = new(new(filter, NullLogger<OutlierFilterService>.Instance), new(), interpolator,
            Options.Create(new TrajectoryStoreOptions()), filter, NullLogger<TrajectoryStoreService>.Instance, new(), new());
        _buffer = new(poller, NullLogger<TrafficBufferService>.Instance);

        var points = new PointsDataService(NullLogger<PointsDataService>.Instance, poller, Files);
        var allAirports = new AirportsDatService(NullLogger<AirportsDatService>.Instance, Files);
        var airports = new AirportSwitchService(allAirports, points,
            _history, NullLogger<AirportSwitchService>.Instance, Files);
        var metar = new MetarService(new FakeWeb(_ => new(System.Net.HttpStatusCode.NotFound)), Options.Create(new MetarOptions()), airports, NullLogger<MetarService>.Instance);
        var computer = new VirtualNoiseComputerService(points, Certified, Aircraft, metar, airports, allAirports,
            NullLogger<VirtualNoiseComputerService>.Instance);
        _live = new(_buffer, new(_store, interpolator, computer, _presence, new(Aircraft, _presence, Certified)),
            computer, _history, poller, NullLogger<LiveNoiseService>.Instance);

        Station = points.GetAllRaw().First(p => p.Enabled);
    }

    private VirtualNoisePoint Station { get; }

    /// <summary>An aircraft that flies north over the station, right above it 200 s after T0.</summary>
    private void Poll(int second, string? category = null)
    {
        var at     = T0.AddSeconds(second);
        var north  = Speed * (second - 200) / 111_195.0;
        var states = new List<AircraftState>
        {
            new("abc123", "TST1", null, Station.Lon, Station.Lat + north, 700, Speed, 0, OnGround: false, VerticalRate: 0, Category: category),
        };
        _presence.UpdatePresence(states);
        _store.Ingest(states, at);
        _buffer.Push(new AircraftSnapshot(at, states));
        _live.Refresh(at);
    }

    private IReadOnlyList<NoiseHistoryStep> Recorded(int resolution = 10) =>
        _history.GetHistory(Station.Id, T0.AddHours(-1), T0.AddHours(1), resolution).Steps;

    [Fact]
    public void WhatTheMapReceives_SaysTheSameAsTheFrames()
    {
        for (var s = 0; s <= 210; s += 30) Poll(s);

        var frames   = _live.Timeline;
        var timeline = NoiseTimeline.From(frames)!;

        timeline.StartUtc.Should().Be(T0.AddSeconds(150));
        timeline.Known.Should().HaveCount(61).And.OnlyContain(known => known);
        timeline.Points.Select(p => p.PointId).Should().Equal(frames[0].Items.Select(i => i.PointId));
        var station = timeline.Points.Single(p => p.PointId == Station.Id);
        for (var s = 0; s < frames.Count; s++)
        {
            var item = frames[s].Items.Single(i => i.PointId == Station.Id);
            var sent = station.Total_dB[s];
            sent.HasValue.Should().Be(item.HasData);
            if (sent is null) continue;
            sent.Should().BeApproximately(item.LpTotal_dB, 0.051);
            var heard = station.Aircraft.Should().ContainSingle().Subject;
            heard.Callsign.Should().Be(item.Contributions![0].Callsign);
            heard.Lp_dB[s - heard.First].Should().Be(sent);
            heard.Distance_m[s - heard.First].Should().Be((int)Math.Round(item.Contributions[0].Distance_m));
        }
        station.Total_dB.Should().Contain(l => l > 40);
    }

    [Fact]
    public void AnAirportVehicleMakesNoAircraftNoise()
    {
        for (var s = 0; s <= 210; s += 30) Poll(s, "C2");
        _live.Timeline.Should().NotBeEmpty().And.OnlyContain(f => f.Items.All(i => !i.HasData));
    }

    [Fact]
    public void ASecondWithoutData_IsNotSentAsSilence()
    {
        NoiseFrame At(int s) => new() { CapturedAtUtc = T0.AddSeconds(s), Items = [new("p", 0, 0, T0, false)] };

        var timeline = NoiseTimeline.From([At(0), At(3)])!;

        timeline.Known.Should().Equal(true, false, false, true);
        timeline.Points.Should().ContainSingle().Which.Total_dB.Should().BeEmpty();
        NoiseTimeline.From([]).Should().BeNull();
    }

    [Fact]
    public void EachSecondIsRecordedOnce_WhateverTheNumberOfRefreshes()
    {
        for (var s = 0; s <= 600; s += 30)
        {
            Poll(s);
            _live.Refresh(T0.AddSeconds(s + 12.4));   // a station was added, the level was changed…
        }

        _history.GetCount(Station.Id).Should().Be(553);
        Recorded().Select(o => o.Seconds).Should().Equal(Enumerable.Repeat(10, 55).Append(3));
    }

    [Fact]
    public void LoudestSecondIsTheOneOfTheOverflight_EvenBetweenTwoPolls()
    {
        for (var s = 0; s <= 600; s += 30) Poll(s);

        var loudest = Recorded().MaxBy(o => o.Lmax_dB)!;
        (loudest.CapturedAtUtc - T0).TotalSeconds.Should().BeInRange(190, 210);   // directivity: not exactly above
        Recorded()[0].Lmax_dB.Should().BeNull();
    }

    [Fact]
    public void TimelineCoversTheTimeShownUntilTheNextPoll()
    {
        for (var s = 0; s <= 240; s += 30) Poll(s);

        _live.Timeline.Select(f => (f.CapturedAtUtc - T0).TotalSeconds).Should().Equal(Enumerable.Range(180, 61).Select(s => (double)s));
        var now  = _live.FrameShownAt(T0.AddSeconds(265))!;
        var item = now.Items.Single(i => i.PointId == Station.Id);
        (now.CapturedAtUtc - T0).TotalSeconds.Should().Be(205);
        item.Contributions.Should().ContainSingle(c => c.Icao24 == "abc123");
        item.LpTotal_dB.Should().BeApproximately(item.Contributions![0].Lp_dB, 1e-9);
    }

    [Fact]
    public void WithoutDataThereIsNoSilence()
    {
        for (var s = 0; s <= 240; s += 30) Poll(s);
        for (var s = 270; s <= 600; s += 30) _live.Refresh(T0.AddSeconds(s));   // OpenSky no longer answers

        _live.FrameShownAt(T0.AddSeconds(600)).Should().BeNull();
        _history.GetCount(Station.Id).Should().Be(301);      // two polls after the last snapshot

        for (var s = 630; s <= 720; s += 30) Poll(s);
        _history.GetCount(Station.Id).Should().Be(301 + 31);
        Recorded().Should().NotContain(o => o.CapturedAtUtc > T0.AddSeconds(300) && o.CapturedAtUtc < T0.AddSeconds(630));
    }

    private sealed class Env : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = "Test";
        public string ApplicationName { get; set; } = "Test";
        public string ContentRootPath { get; set; } = AppContext.BaseDirectory;
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }
}

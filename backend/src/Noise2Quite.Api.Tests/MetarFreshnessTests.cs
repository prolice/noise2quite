using System.Net;
using FluentAssertions;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>An old report is forgotten, and a failure is not left alone until the next quarter of an hour.</summary>
public sealed class MetarFreshnessTests
{
    private static readonly DateTimeOffset Start = new(2026, 12, 23, 12, 0, 0, TimeSpan.Zero);

    private readonly Clock _clock = new(Start);
    private Func<HttpResponseMessage> _answer = () => Report(Start);
    private readonly FakeWeb _web;
    private readonly Airports _airports;
    private readonly MetarService _metar;

    public MetarFreshnessTests()
    {
        _web = new FakeWeb(_ => _answer());
        var files = new ResourcePathResolver(new Env());
        _airports = new Airports(NullLogger<Airports>.Instance, files);
        _metar = new MetarService(_web, Options.Create(new MetarOptions()), _airports,
            NullLogger<MetarService>.Instance, _clock);
    }

    [Fact]
    public async Task AReport_IsForgottenAfter90Minutes()
    {
        await _metar.RefreshAsync();
        _answer = () => new(HttpStatusCode.BadGateway);

        _clock.Advance(TimeSpan.FromMinutes(90));
        await _metar.RefreshAsync();
        _metar.CurrentMeteo.Qnh_hPa.Should().Be(1012);

        _clock.Advance(TimeSpan.FromMinutes(1));
        _metar.Current.Should().BeNull();
        _metar.CurrentMeteo.Qnh_hPa.Should().BeNull();
    }

    [Fact]
    public async Task AnAnswerThatIsAlreadyOld_IsNotUsed()
    {
        _answer = () => Report(Start.AddMinutes(-100));
        (await _metar.RefreshAsync()).Should().BeNull();
    }

    [Fact]
    public async Task TheAgeAndTheFlightCategory_ComeFromTheObservation()
    {
        _answer = () => Report(Start.AddMinutes(-10));
        var report = await _metar.RefreshAsync();
        report!.ObservedAtUtc.Should().Be(Start.AddMinutes(-10));
        report.FlightCategory.Should().Be("MVFR");
    }

    [Fact]
    public async Task AFailure_IsRetriedSoon_ThenLessOften_AndASuccessGoesBackToNormal()
    {
        _answer = () => new(HttpStatusCode.BadGateway);
        var minutes = new List<int>();
        for (var minute = 0; minute <= 60; minute++)
        {
            if (minute == 20) _answer = () => Report(_clock.GetUtcNow());
            if (minute > 0) _clock.Advance(TimeSpan.FromMinutes(1));
            await _metar.CheckAsync();
            while (minutes.Count < _web.Calls.Count) minutes.Add(minute);
        }

        // 1, 2, 4, 8 and 15 minutes after each failure, then every 15 minutes.
        minutes.Should().Equal(0, 1, 3, 7, 15, 30, 45, 60);
    }

    [Fact]
    public async Task TheService_AsksAtTheStart_ThenAsTheMinutesPass()
    {
        using var asked = new SemaphoreSlim(0);
        _answer = () => { asked.Release(); return new(HttpStatusCode.BadGateway); };
        await _metar.StartAsync(default);
        (await asked.WaitAsync(TimeSpan.FromSeconds(30))).Should().BeTrue("it asks at once");

        // However slow the machine is: minutes pass until it asks again.
        var again = false;
        for (var i = 0; i < 600 && !again; i++)
        {
            _clock.Tick();
            again = await asked.WaitAsync(TimeSpan.FromMilliseconds(50));
        }
        again.Should().BeTrue();
        await _metar.StopAsync(default);
    }

    private static HttpResponseMessage Report(DateTimeOffset at) => FakeWeb.Json(
        $$"""[{"icaoId":"EBCI","obsTime":{{at.ToUnixTimeSeconds()}},"temp":6,"dewp":4,"altim":1012,"wdir":"VRB","wspd":3,"fltCat":"MVFR"}]""");

    /// <summary>A clock moved by hand; its only timer is the one of the background loop.</summary>
    private sealed class Clock(DateTimeOffset now) : TimeProvider
    {
        private TimerCallback? _tick;
        private object? _state;

        public override DateTimeOffset GetUtcNow() => now;
        public void Advance(TimeSpan by) => now += by;

        /// <summary>One minute later, and the timer says so.</summary>
        public void Tick()
        {
            Advance(TimeSpan.FromMinutes(1));
            _tick!(_state);
        }

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            period.Should().Be(TimeSpan.FromMinutes(1));
            (_tick, _state) = (callback, state);
            return new Handle();
        }

        private sealed class Handle : ITimer
        {
            public bool Change(TimeSpan dueTime, TimeSpan period) => true;
            public void Dispose() { }
            public ValueTask DisposeAsync() => default;
        }
    }

    private sealed class Env : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = "Test";
        public string ApplicationName { get; set; } = "Test";
        public string ContentRootPath { get; set; } = AppContext.BaseDirectory;
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }
}

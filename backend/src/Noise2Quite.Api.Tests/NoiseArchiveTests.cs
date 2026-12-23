using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>The noise history survives a restart, a failure of the storage and a change of place.</summary>
public class NoiseArchiveTests
{
    private static readonly DateTime T0 = new(2026, 1, 1, 12, 0, 0, DateTimeKind.Utc);
    private readonly Storage _storage = new();

    /// <summary>One run of the server.</summary>
    private sealed class Server(Storage storage)
    {
        private readonly Clock _clock = new();
        public NoiseHistoryService History { get; } = new(NullLogger<NoiseHistoryService>.Instance, archived: true);
        public NoiseArchiveService Archive => field ??= new(History, storage, NullLogger<NoiseArchiveService>.Instance, _clock);

        public Server Record(int from, int to, Func<int, double> level, string series = "S")
        {
            for (var s = from; s < to; s++)
            {
                var (at, dB) = (T0.AddSeconds(s), level(s));
                _clock.Now = at;
                History.PushFrame(new NoiseFrame
                {
                    CapturedAtUtc = at,
                    Items = [new("P", dB, dB > 0 ? 1 : 0, at, dB > 0, dB > 0 ? [new("4ca123", "RYR1", dB, 900)] : []) { Series = series }],
                });
            }
            return this;
        }

        public (IReadOnlyList<NoiseHistoryStep> Steps, NoiseStatistics Statistics) Read()
            => History.GetHistory("P", T0, T0.AddHours(24), 10);
    }

    // An aircraft that rises to 70 dB at second 600, every half hour.
    private static double Flights(int s) => s % 1800 is >= 560 and <= 640 ? 70 - Math.Abs(s % 1800 - 600) / 2.0 : 0;

    [Fact]
    public async Task ARestart_LosesNothing()
    {
        var before = new Server(_storage).Record(0, 5000, Flights);
        await before.Archive.StopAsync(default);

        var after = new Server(_storage).Record(5000, 7200, Flights);
        await after.Archive.RestoreAsync(default);

        var unbroken = new Server(new Storage()).Record(0, 7200, Flights);
        after.Read().Steps.Should().Equal(unbroken.Read().Steps);
        after.Read().Statistics.Should().Be(unbroken.Read().Statistics);
        after.History.GetCount("P").Should().Be(7200);
        after.History.GetRecent("S", T0.AddHours(2)).Passes.Should().Equal(unbroken.History.GetRecent("S", T0.AddHours(2)).Passes)
            .And.HaveCount(4);
    }

    [Fact]
    public async Task AnHourSavedInTwoRuns_KeepsBothParts()
    {
        await new Server(_storage).Record(0, 1000, _ => 60).Archive.SaveAsync(default);
        await new Server(_storage).Record(2000, 3000, _ => 60).Archive.SaveAsync(default);    // saved before it is restored

        var total = (await _storage.GetTotalsAsync("S", T0, default)).Should().ContainSingle().Subject;
        total.Seconds.Should().Be(2000);
        (10 * Math.Log10(total.Energy / total.Seconds)).Should().BeApproximately(60, 0.01);
    }

    [Fact]
    public async Task WhatCouldNotBeSaved_IsSavedLater()
    {
        var server = new Server(_storage);
        _storage.Down = true;
        await server.Record(0, 4000, Flights).Archive.SaveAsync(default);
        _storage.Hours.Should().BeEmpty();

        _storage.Down = false;
        await server.Record(4000, 4100, Flights).Archive.SaveAsync(default);
        (await _storage.GetTotalsAsync("S", T0, default)).Sum(h => h.Seconds).Should().Be(4100);
        _storage.Passes.Should().HaveCount(2);
    }

    [Fact]
    public async Task APointThatMoved_StartsAgain_AndItsOldPlaceIsKept()
    {
        var server = new Server(_storage).Record(0, 100, _ => 80).Record(100, 200, _ => 50, series: "elsewhere");
        server.Read().Statistics.Lmax_dB.Should().Be(50);

        await server.Archive.SaveAsync(default);
        (await _storage.GetTotalsAsync("S", T0, default)).Single().Seconds.Should().Be(100);
        (await _storage.GetTotalsAsync("elsewhere", T0, default)).Single().Seconds.Should().Be(100);
    }

    [Fact]
    public async Task AnAirportSwitch_SavesWhatWasRecorded()
    {
        var server = new Server(_storage).Record(0, 100, _ => 80);
        server.History.Reset();
        await server.Archive.SaveAsync(default);
        _storage.Hours.Should().ContainSingle();
    }

    [Fact]
    public void WithoutStorage_NothingIsSetAside()
    {
        var history = new NoiseHistoryService(NullLogger<NoiseHistoryService>.Instance);
        history.PushFrame(new NoiseFrame { CapturedAtUtc = T0, Items = [new("P", 60, 1, T0, true)] });
        history.TakeUnsaved().Hours.Should().BeEmpty();
    }

    [Fact]
    public void APass_HasItsLoudestSecondAndItsWholeEnergy()
    {
        // 60 dB for 100 s carry as much as 80 dB for 1 s.
        var server = new Server(_storage).Record(0, 200, s => s is >= 50 and < 150 ? s == 100 ? 60.01 : 60 : 0);
        server.History.GetRecent("S", T0.AddSeconds(200)).Passes.Should().ContainSingle().Which.Should()
            .Be(new NoisePass("4ca123", "RYR1", T0.AddSeconds(50), T0.AddSeconds(100), 60, 80, 900, 100));
    }

    [Theory]
    [InlineData(30, 1)]
    [InlineData(31, 2)]
    public void TheSameAircraftHeardAgain_IsAnotherPassAfterMoreThan30Seconds(int gap, int passes)
        => new Server(_storage).Record(0, 200, s => s <= 20 || s >= 20 + gap && s <= 100 ? 60 : 0)
            .History.GetRecent("S", T0.AddSeconds(200)).Passes.Should().HaveCount(passes);

    [Fact]
    public void AQuietAircraft_IsNotListed()
        => new Server(_storage).Record(0, 100, s => s < 50 ? 44.9 : 0).History.GetRecent("S", T0.AddSeconds(100)).Passes.Should().BeEmpty();

    [Fact]
    public void ASeriesChangesWithThePlaceAndTheCone_AndIsAValidKey()
    {
        var point = new VirtualNoisePoint("a/b#1", "A", 50.47, 4.42, true);
        var key   = NoiseSeries.Of("EBCI", point, new ListeningCone(70, 5));
        key.Should().Be("EBCI|A_B_1|50.47000|4.42000|70|5|m1");
        NoiseSeries.Of("EBCI", point with { Name = "B" }, new ListeningCone(70, 5)).Should().Be(key);
        NoiseSeries.Of("EBCI", point with { Lat = 50.48 }, new ListeningCone(70, 5)).Should().NotBe(key);
        NoiseSeries.Of("EBCI", point, new ListeningCone(75, 5)).Should().NotBe(key);
    }

    /// <summary>The real client against Azurite. Set N2Q_TEST_TABLES to its connection string.</summary>
    [TablesFact]
    public async Task TableStorage_GivesBackWhatItWasGiven()
    {
        var tables = new TableNoiseArchive(Options.Create(new NoiseArchiveOptions { ConnectionString = TablesFactAttribute.Tables! }));
        var series = NoiseSeries.Of("EBCI", new($"it's {Guid.NewGuid():N}", "A", 50.47, 4.42, true), new ListeningCone(70, 5));
        var server = new Server(_storage).Record(0, 7300, Flights, series);
        var (hours, passes) = server.History.TakeUnsaved();

        // In two parts, as after a restart; the second time over what is there.
        var half = hours[0] with { Slots = hours[0].Slots.Select((s, i) => i < 100 ? s : default).ToArray() };
        foreach (var hour in hours.Prepend(half)) await tables.SaveAsync(hour, default);
        foreach (var (s, pass) in passes.Concat(passes)) await tables.SaveAsync(s, pass, default);

        var read = await tables.GetHoursAsync(series, T0, default);
        read.Should().HaveCount(3);
        foreach (var (a, b) in read.Zip(hours))
        {
            a.StartUtc.Should().Be(b.StartUtc);
            a.StartUtc.Kind.Should().Be(DateTimeKind.Utc);
            foreach (var (x, y) in a.Slots.Zip(b.Slots))
            {
                x.Energy.Should().BeApproximately(y.Energy, y.Energy * 1e-6);
                (x with { Energy = 0 }).Should().Be(y with { Energy = 0 });
            }
        }
        (await tables.GetTotalsAsync(series, T0.AddHours(1), default)).Select(t => t.Seconds).Should().Equal(3600, 100);
        (await tables.GetPassesAsync(series, T0, default)).Should().Equal(passes.Select(p => p.Pass)).And.HaveCount(4);
        (await tables.GetPassesAsync(series, T0.AddHours(1), default)).Should().HaveCount(2);
        (await tables.GetTotalsAsync("nobody", T0, default)).Should().BeEmpty();
    }

    internal sealed class TablesFactAttribute : FactAttribute
    {
        public static readonly string? Tables = Environment.GetEnvironmentVariable("N2Q_TEST_TABLES");
        public TablesFactAttribute() { if (string.IsNullOrEmpty(Tables)) Skip = "Azurite is not running (N2Q_TEST_TABLES)."; }
    }

    private sealed class Clock : TimeProvider
    {
        public DateTime Now = T0;
        public override DateTimeOffset GetUtcNow() => new(Now);
    }

    /// <summary>Same rules as the tables, slots packed included.</summary>
    internal sealed class Storage : INoiseArchive
    {
        public bool Down;
        public readonly SortedDictionary<(string, DateTime), byte[]> Hours = [];
        public readonly SortedDictionary<(string, DateTime, string), NoisePass> Passes = [];

        public Task SaveAsync(NoiseHour hour, CancellationToken ct)
        {
            Check();
            var key = (hour.Series, hour.StartUtc);
            Hours[key] = TableNoiseArchive.Pack(hour.MergedWith(Hours.TryGetValue(key, out var old) ? hour with { Slots = TableNoiseArchive.Unpack(old) } : null).Slots);
            return Task.CompletedTask;
        }

        public Task SaveAsync(string series, NoisePass pass, CancellationToken ct)
        {
            Check();
            Passes[(series, pass.StartUtc, pass.Icao24)] = pass;
            return Task.CompletedTask;
        }

        public Task<IReadOnlyList<NoiseHour>> GetHoursAsync(string series, DateTime fromUtc, CancellationToken ct)
        {
            Check();
            return Task.FromResult<IReadOnlyList<NoiseHour>>(Hours.Where(h => h.Key.Item1 == series && h.Key.Item2 >= fromUtc.AddHours(-1))
                .Select(h => new NoiseHour(series, h.Key.Item2, TableNoiseArchive.Unpack(h.Value))).ToList());
        }

        public async Task<IReadOnlyList<NoiseHourTotal>> GetTotalsAsync(string series, DateTime fromUtc, CancellationToken ct)
            => (await GetHoursAsync(series, fromUtc, ct)).Select(h => h.Total).ToList();

        public Task<IReadOnlyList<NoisePass>> GetPassesAsync(string series, DateTime fromUtc, CancellationToken ct)
        {
            Check();
            return Task.FromResult<IReadOnlyList<NoisePass>>(Passes.Where(p => p.Key.Item1 == series && p.Key.Item2 >= fromUtc).Select(p => p.Value).ToList());
        }

        private void Check() { if (Down) throw new HttpRequestException("down"); }
    }
}

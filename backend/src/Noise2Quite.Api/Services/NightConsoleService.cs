using Microsoft.Extensions.Caching.Memory;
using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <param name="Saved">The flights are all there; otherwise nothing can be computed.</param>
/// <param name="Recorded">Share of the day with traffic data, 0 to 1.</param>
/// <param name="Missing">Aircraft without a track.</param>
/// <param name="Rebuilt">Flights that the traces lacked and that the agent rebuilt. Null: saved before it did, and worth reading again.</param>
/// <param name="Stations">With their noise, out of those of the site.</param>
/// <param name="Metar">One sign for each half hour from <paramref name="FromUtc"/>, midnight at the airport: see <see cref="PastWeather.HalfHours"/>.</param>
/// <param name="Lack">Why its flights are not all saved. Null: they are.</param>
public sealed record NightDay(DateOnly Date, bool Saved, int Flights, double Recorded, int Missing, int Stations, bool Linked, long FromUtc, string Metar, int? Rebuilt, NightLack? Lack);

/// <summary>NotPublished: the source has no archive yet, nothing can be done here. Failed and NotRead: on our side.</summary>
public enum LackKind { NotPublished, Failed, NotRead }
/// <param name="LookedUtc">Last time the agent looked for it. Null: never.</param>
public sealed record NightLack(LackKind Kind, DateTime? LookedUtc);

/// <param name="Days">Same order as the days of the answer; null when it is not computed.</param>
public sealed record NightStation(string Id, string Name, IReadOnlyList<NightCell?> Days);
public sealed record NightCell(double? Lden_dB, int Passes);

public sealed record NightLinks(
    int Days, IReadOnlyList<NoiseShare> Types, IReadOnlyList<NoiseShare> Airlines, IReadOnlyList<NoiseShare> Kinds, IReadOnlyList<NoiseHourLink> Hours);

/// <param name="Completion">Days of a station with their noise, 0 to 1.</param>
public sealed record NightOverview(
    string Airport, string Timezone, double Completion, IReadOnlyList<NightDay> Days, IReadOnlyList<NightStation> Stations, NightLinks Links);

/// <param name="Waiting">Asked, but the agent has not started.</param>
/// <param name="GbSeconds">Estimated use of Azure Functions since the first of the month.</param>
public sealed record NightRuns(DateTime NowUtc, DateTime NextUtc, IReadOnlyList<NightRunItem> Runs, IReadOnlyList<RunRequest> Waiting, double GbSeconds, int FreeGbSeconds);
public sealed record NightRunItem(NightRun Run, bool Cut);

/// <param name="Flights">Read them again too.</param>
/// <param name="OnlyMissing">Nothing again: only the flights and the noise that are not there.</param>
/// <param name="PointIds">Only these stations. Null: all of them.</param>
/// <param name="Days">Only these days of the period. Null: all of them.</param>
/// <param name="PointId">One station, as asked by a page opened before <paramref name="PointIds"/> existed.</param>
public sealed record NightAsk(DateOnly From, DateOnly To, bool Flights = false, IReadOnlyList<string>? PointIds = null, bool OnlyMissing = false, IReadOnlyList<DateOnly>? Days = null, string? PointId = null);

public enum NightAnswer { Asked, Busy, WrongDays, NoStation, NotRecorded }

/// <summary>What the console of the administrators shows of Noise2Quite.TrackAgent, and what they ask it.</summary>
public sealed class NightConsoleService(
    IRunStore runs, INoiseDayStore noise, TrackHistoryService history, PastNoiseService past, PointsDataService points,
    Airports airports) : IDisposable
{
    /// <summary>Reading the flights of a day again takes minutes and 3.5 GB of download.</summary>
    public const int MaxFlightDays = 3;
    /// <summary>A request that nobody has taken after this time is forgotten.</summary>
    private static readonly TimeSpan Patience = TimeSpan.FromMinutes(20);
    private const double InstanceGb = 0.5;
    private const int    FreeGbSeconds = 100_000;

    private readonly MemoryCache   _known = new(new MemoryCacheOptions());
    private readonly SemaphoreSlim _asking = new(1, 1);
    private string? _lastEnded;

    public async Task<NightRuns> RunsAsync(CancellationToken ct)
    {
        var now   = history.Now.UtcDateTime;
        var month = new DateTime(now.Year, now.Month, 1, 0, 0, 0, DateTimeKind.Utc);
        var since = now.AddDays(-14) < month ? now.AddDays(-14) : month;
        var all   = await runs.ListAsync(since, ct);

        // What was computed or saved again must not stay hidden behind what this server remembers.
        var ended = all.FirstOrDefault(r => r.EndUtc is not null)?.Id;
        if (ended != _lastEnded)
        {
            if (_lastEnded is not null) { history.Forget(); past.Forget(); }
            _known.Clear();
            _lastEnded = ended;
        }
        var spent = all.Where(r => r.StartUtc >= month).Sum(r => ((r.EndUtc ?? r.SeenUtc) - r.StartUtc).TotalSeconds) * InstanceGb;
        return new NightRuns(now, Next(now), all.Take(30).Select(r => new NightRunItem(r, r.IsCut(now))).ToList(),
            Waiting(await runs.RequestsAsync(ct), all, now), Math.Round(spent), FreeGbSeconds);
    }

    public Task<NightRun?> RunAsync(string id, CancellationToken ct) => runs.ReadAsync(id, ct);

    /// <param name="days">The last ones; 0: all those kept.</param>
    public async Task<NightOverview> OverviewAsync(int days, CancellationToken ct)
    {
        var airport = airports.Current;
        var today   = TrackHistoryService.DateAt(airport, history.Now);
        var key     = (airport.Icao, days, today);
        if (_known.TryGetValue(key, out NightOverview? known)) return known!;

        if (days == 0) days = KeptDays.Back(today);
        var first    = today.AddDays(-days);
        var stations = points.VisibleTo(null).Where(p => p.Enabled).ToList();
        var reading  = Task.WhenAll(stations.Select(p => noise.ReadDaysAsync(points.SeriesOf(airport.Icao, p), first, ct)));
        var links    = (await noise.ReadLinksAsync(airport.Icao, first, ct)).Where(l => l.Date < today).ToList();
        var flights  = (await history.DaysAsync(airport, signedIn: true, ct)).ToDictionary(d => d.Date);
        var levels   = (await reading).Select(all => all.ToDictionary(d => d.Date)).ToList();

        var dates = Enumerable.Range(0, days).Select(i => first.AddDays(i)).ToList();
        var list  = new List<NightDay>();
        // Every run looks again for all that is missing, twice a day: the last ones say why.
        IReadOnlyList<NightRun>? recent = null;
        foreach (var date in dates)
        {
            var day = flights.GetValueOrDefault(date);
            var (from, to) = TrackHistoryService.PeriodOf(airport, date);
            var unsaved = await history.UnsavedAsync(airport, date, ct);
            if (unsaved.Count > 0) recent ??= await runs.ListAsync(history.Now.UtcDateTime.AddDays(-3), ct);
            list.Add(new NightDay(date, unsaved.Count == 0, day?.Tracks ?? 0, day?.Recorded ?? 0, day?.Missing ?? 0,
                levels.Count(l => l.ContainsKey(date)), links.Any(l => l.Date == date),
                from, PastWeather.HalfHours(await history.WeatherAsync(airport, from, to, ct), from, to), day?.Rebuilt, LackOf(unsaved, recent ?? [], airport.Icao)));
        }
        var all = list.Count * stations.Count;
        return _known.Set(key, new NightOverview(airport.Icao, airport.Timezone, all == 0 ? 0 : Math.Round(list.Sum(d => d.Stations) / (double)all, 4), list,
            stations.Select((p, i) => new NightStation(p.Id, p.Name, dates.Select(d => levels[i].TryGetValue(d, out var l) ? new NightCell(l.Lden_dB, l.PassCount) : null).ToList())).ToList(),
            new NightLinks(links.Count, NoiseLinks.Together(links.SelectMany(l => l.Types)), NoiseLinks.Together(links.SelectMany(l => l.Airlines)),
                NoiseLinks.Together(links.SelectMany(l => l.Kinds)),
                Enumerable.Range(0, 24).Select(h => new NoiseHourLink(links.Sum(l => l.Hours[h].Flights), links.Sum(l => l.Hours[h].Energy))).ToList())),
            TimeSpan.FromMinutes(1));
    }

    /// <param name="recent">The latest first.</param>
    public static NightLack? LackOf(IReadOnlyList<DateOnly> unsaved, IReadOnlyList<NightRun> recent, string icao)
    {
        if (unsaved.Count == 0) return null;
        // An archive that is not published is so for every airport; a failure is that of one of them.
        var looks = unsaved.Select(day => recent.SelectMany(r => r.Steps.Reverse().Select(s => (Step: s, At: r.EndUtc ?? r.SeenUtc)))
            .FirstOrDefault(x => x.Step.Kind == RunKind.Flights && x.Step.Date == day
                && (x.Step.State == RunState.Skipped || (x.Step.Airport ?? Airports.DefaultIcao).Equals(icao, StringComparison.OrdinalIgnoreCase)))).ToList();
        var kind = looks.Any(l => l.Step?.State == RunState.Failed) ? LackKind.Failed
            : looks.All(l => l.Step?.State == RunState.Skipped) ? LackKind.NotPublished : LackKind.NotRead;
        return new NightLack(kind, looks.Where(l => l.Step is not null).Select(l => (DateTime?)l.At).Max());
    }

    /// <summary>One request at a time: the agent is a small computer.</summary>
    public async Task<NightAnswer> AskAsync(NightAsk ask, string? who, CancellationToken ct)
    {
        var airport = airports.Current;
        if (!airport.Nightly) return NightAnswer.NotRecorded;
        var today   = TrackHistoryService.DateAt(airport, history.Now);
        if (ask.To < ask.From || ask.To >= today || ask.From < KeptDays.First(today)) return NightAnswer.WrongDays;
        var days    = ask.Days?.Distinct().Order().ToList();
        if (days is not null && (days.Count == 0 || days[0] != ask.From || days[^1] != ask.To)) return NightAnswer.WrongDays;
        var period  = ask.To.DayNumber - ask.From.DayNumber + 1;
        if (ask is { Flights: true, OnlyMissing: false } && (days?.Count ?? period) > MaxFlightDays) return NightAnswer.WrongDays;
        var found   = (ask.PointIds ?? (ask.PointId is null ? null : [ask.PointId]))?.Distinct(StringComparer.OrdinalIgnoreCase).Select(id => points.Find(id, null)).ToList();
        if (found is not null && (found.Count == 0 || found.Any(p => p is not { Enabled: true }))) return NightAnswer.NoStation;
        var ids     = found?.Select(p => p!.Id).ToList();

        await _asking.WaitAsync(ct);
        try
        {
            var now = history.Now.UtcDateTime;
            var all = await runs.ListAsync(now.AddDays(-2), ct);
            if (all.Any(r => r.State == RunState.Running && !r.IsCut(now)) || Waiting(await runs.RequestsAsync(ct), all, now).Count > 0) return NightAnswer.Busy;
            await runs.AskAsync(new RunRequest($"{CosmosRunStore.IdOf(now)}-{Guid.NewGuid():N}"[..27], now, who, ask.From, ask.To, ask.Flights,
                ids is [var one] ? one : null, ask.OnlyMissing, airport.Icao, ids is { Count: > 1 } ? ids : null, days?.Count < period ? days : null), ct);
            return NightAnswer.Asked;
        }
        finally { _asking.Release(); }
    }

    private static List<RunRequest> Waiting(IEnumerable<RunRequest> asked, IReadOnlyList<NightRun> all, DateTime now)
        => asked.Where(r => now - r.AskedUtc < Patience && all.All(run => run.Request?.Id != r.Id)).OrderBy(r => r.AskedUtc).ToList();

    /// <summary>The timer of the agent: 04:30 and 10:30 UTC.</summary>
    public static DateTime Next(DateTime now)
    {
        var first = now.Date.AddHours(4.5);
        return now < first ? first : now < first.AddHours(6) ? first.AddHours(6) : first.AddDays(1);
    }

    public void Dispose() { _known.Dispose(); _asking.Dispose(); }
}

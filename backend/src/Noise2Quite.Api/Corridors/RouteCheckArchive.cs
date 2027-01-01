using System.Diagnostics;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Corridors;

/// <summary>What the daily check is doing, for the console of the administrators. One computation at a time.</summary>
public sealed class RouteCheckDailyState
{
    public const int EveryMinutes = 15;
    /// <summary>Days looked at, at each pass.</summary>
    public const int Days = 30;
    /// <summary>A year, and some days.</summary>
    public const int KeepDays = 400;

    public SemaphoreSlim One { get; } = new(1, 1);
    public DateTimeOffset? LastPassUtc { get; set; }
    /// <summary>Null when the last pass went well.</summary>
    public string? LastError { get; set; }
    /// <summary>Why the last pass computed nothing, when so.</summary>
    public string? LastNote  { get; set; }
    public int LastStored { get; set; }
    public string? Running { get; set; }
}

/// <summary>A stored day, read.</summary>
public sealed record StoredRouteChecks(RouteCheckDay Day, IReadOnlyList<JsonElement> Flights);

/// <summary>
/// Keeps the route check of each past day. The site reads what is kept instead of computing again, so that a day,
/// once judged, stays as it was judged.
/// </summary>
public sealed class RouteCheckArchive(AppDbContext db, RouteCheckService checks, TrackHistoryService history, Airports airports,
    RouteCheckDailyState state, IOptions<JsonOptions> json)
{
    private static string Id(DateOnly date) => $"{date:yyyy-MM-dd}";
    /// <summary>A setting that came with the crossings and the turns flown over a point: the days kept before it do not have them.</summary>
    private const string Since = "\"flyOverRadiusNm\"";

    /// <summary>Of the routes and of the corridor: stored days computed with another one followed other rules.</summary>
    public string Fingerprint(IReadOnlyList<PublishedRoute> routes)
    {
        // "engine": the way flights are judged, with the same routes and settings. 6 gives a flight the route whose corridor holds the most of its miles:
        // to raise whenever a verdict or a route may change, so that the days kept before say so.
        var text = new StringBuilder(JsonSerializer.Serialize(checks.Settings)).Append("|engine 6");
        foreach (var r in routes.OrderBy(r => r.Id, StringComparer.Ordinal))
            text.Append('|').Append(r.Id).Append(r.Kind).Append(r.Runway).AppendJoin(';', r.Path.Select(p => $"{p.Lat:0.#####},{p.Lon:0.#####}"));
        // Only where there is such a rule: the days kept for the other airports stay those of today's rules.
        if (checks.LandReturnRule(airports.Current) is { } back) text.Append("|land ").Append(JsonSerializer.Serialize(back));
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text.ToString())))[..12].ToLowerInvariant();
    }

    /// <summary>Past, and everything received during it is saved.</summary>
    public async Task<bool> ReadyAsync(DateOnly date, CancellationToken ct)
        => date < TrackHistoryService.DateAt(airports.Current, history.Now) && await history.IsSavedAsync(airports.Current, date, ct);

    /// <summary>Judges the day and replaces what was kept of it. Null when no route is loaded, or when the day is not ready.</summary>
    public async Task<RouteCheckDay?> StoreAsync(DateOnly date, string by, CancellationToken ct)
    {
        var airport = airports.Current;
        if (await checks.RoutesAsync(airport, ct) is not { } routes || !await ReadyAsync(date, ct)) return null;
        await state.One.WaitAsync(ct);
        try
        {
            state.Running = Id(date);
            var watch = Stopwatch.StartNew();
            var (from, to) = TrackHistoryService.PeriodOf(airport, date);
            var period  = await checks.PeriodAsync(airport, routes, from, to, positions: false, ct);
            var options = json.Value.SerializerOptions;
            using var packed = new MemoryStream();
            await using (var zip = new GZipStream(packed, CompressionLevel.Optimal, leaveOpen: true))
                await JsonSerializer.SerializeAsync(zip, period.Flights.Select(f => RouteCheckJson.Flight(f, positions: false, paths: false)), options, ct);

            var day = await db.RouteCheckDays.FirstOrDefaultAsync(d => d.Airport == airport.Icao && d.Date == Id(date), ct);
            if (day is null) db.RouteCheckDays.Add(day = new RouteCheckDay { Airport = airport.Icao, Date = Id(date) });
            day.ComputedAtUtc = history.Now.ToUnixTimeSeconds();
            day.By            = by.Length > 64 ? by[..64] : by;
            day.Fingerprint   = Fingerprint(routes);
            day.Flights       = period.Flights.Count;
            day.Followed      = period.Flights.Count(f => f.Check.Verdict == RouteVerdict.Followed);
            day.Deviated      = period.Flights.Count(f => f.Check.Verdict == RouteVerdict.Deviated);
            day.NotAssessable = period.Flights.Count(f => f.Check.Verdict == RouteVerdict.NotAssessable);
            day.NoRoute       = period.Flights.Count(f => f.Check.Verdict == RouteVerdict.NoRoute);
            day.Overflights   = period.Overflights;
            day.Local         = period.Local;
            day.Light         = period.Light;
            day.DepartureRoutes = period.DepartureRoutes;
            day.ApproachRoutes  = period.ApproachRoutes;
            day.Settings      = JsonSerializer.Serialize(checks.Settings, options);
            day.Detail        = packed.ToArray();
            day.Millis        = (int)watch.ElapsedMilliseconds;
            await db.SaveChangesAsync(ct);
            return day;
        }
        finally { state.Running = null; state.One.Release(); }
    }

    public async Task<StoredRouteChecks?> ReadAsync(DateOnly date, CancellationToken ct)
    {
        var icao = airports.Current.Icao;
        var day  = await db.RouteCheckDays.AsNoTracking().FirstOrDefaultAsync(d => d.Airport == icao && d.Date == Id(date), ct);
        if (day is null) return null;
        await using var zip = new GZipStream(new MemoryStream(day.Detail), CompressionMode.Decompress);
        using var file = await JsonDocument.ParseAsync(zip, cancellationToken: ct);
        return new StoredRouteChecks(day, [.. file.RootElement.EnumerateArray().Select(f => f.Clone())]);
    }

    /// <summary>The days of a period that is made of whole days at the airport, all of them kept. Null otherwise: it is computed.</summary>
    public async Task<IReadOnlyList<StoredRouteChecks>?> PeriodAsync(long fromUtc, long toUtc, CancellationToken ct)
    {
        var airport = airports.Current;
        var days = new List<StoredRouteChecks>();
        for (var (date, at) = (TrackHistoryService.DateAt(airport, DateTimeOffset.FromUnixTimeSeconds(fromUtc)), fromUtc); at < toUtc; date = date.AddDays(1))
        {
            var (from, to) = TrackHistoryService.PeriodOf(airport, date);
            if (from != at || to > toUtc || await ReadAsync(date, ct) is not { } day) return null;
            days.Add(day);
            at = to;
        }
        return days.Count > 0 ? days : null;
    }

    /// <summary>One flight as it was judged. Null when its day is not kept.</summary>
    public async Task<JsonElement?> FlightAsync(string icao24, long startUtc, CancellationToken ct)
    {
        var date = TrackHistoryService.DateAt(airports.Current, DateTimeOffset.FromUnixTimeSeconds(startUtc));
        var id   = $"{startUtc}_{icao24}";
        // A flight in the air at midnight is in the two days.
        foreach (var d in new[] { date, date.AddDays(-1) })
            if (await ReadAsync(d, ct) is { } day)
                foreach (var f in day.Flights)
                    if (string.Equals(f.GetProperty("id").GetString(), id, StringComparison.OrdinalIgnoreCase)) return f;
        return null;
    }

    public async Task<IReadOnlyList<RouteCheckDay>> ListAsync(DateOnly from, CancellationToken ct)
    {
        var (icao, first) = (airports.Current.Icao, Id(from));
        // Without the flights: a day weighs tens of kilobytes.
        return await db.RouteCheckDays.AsNoTracking().Where(d => d.Airport == icao && string.Compare(d.Date, first) >= 0)
            .Select(d => new RouteCheckDay
            {
                Id = d.Id, Airport = d.Airport, Date = d.Date, ComputedAtUtc = d.ComputedAtUtc, By = d.By, Fingerprint = d.Fingerprint, Millis = d.Millis, Flights = d.Flights,
                Followed = d.Followed, Deviated = d.Deviated, NotAssessable = d.NotAssessable, NoRoute = d.NoRoute, Overflights = d.Overflights, Local = d.Local, Light = d.Light,
                DepartureRoutes = d.DepartureRoutes, ApproachRoutes = d.ApproachRoutes, Settings = d.Settings,
            }).ToListAsync(ct);
    }

    /// <summary>Judges the past days that are ready and not kept yet, the latest first; forgets those older than a year.</summary>
    /// <returns>Days stored.</returns>
    public async Task<int> CatchUpAsync(CancellationToken ct)
    {
        var airport = airports.Current;
        if (await checks.RoutesAsync(airport, ct) is null) { state.LastNote = "No route is loaded for this airport."; return 0; }
        var today = TrackHistoryService.DateAt(airport, history.Now);
        // Days kept by the first version of the check, which did not say where a flight goes through the limit of its corridor
        // and judged sharp turns as cut corners: judged again, once.
        var kept  = (await ListAsync(today.AddDays(-RouteCheckDailyState.Days), ct)).Where(d => d.Settings.Contains(Since)).Select(d => d.Date).ToHashSet();
        var stored = 0;
        for (var date = today.AddDays(-1); date >= today.AddDays(-RouteCheckDailyState.Days); date = date.AddDays(-1))
            if (!kept.Contains(Id(date)) && await StoreAsync(date, "daily check", ct) is not null) stored++;
        var oldest = Id(today.AddDays(-RouteCheckDailyState.KeepDays));
        await db.RouteCheckDays.Where(d => d.Airport == airport.Icao && string.Compare(d.Date, oldest) < 0).ExecuteDeleteAsync(ct);
        state.LastNote = null;
        return stored;
    }
}

/// <summary>
/// The daily check: every quarter of an hour it looks for past days whose flights are saved and that are not judged yet.
/// The agent saves the flights of a day early in the morning; the day is judged at the next look. It runs on the site,
/// not in the agent: the published routes are loaded here only.
/// </summary>
public sealed class RouteCheckDailyService(IServiceScopeFactory scopes, Airports airports, RouteCheckDailyState state, IOptions<TrackHistoryOptions> options, ILogger<RouteCheckDailyService> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!options.Value.Enabled) return;
        await Task.Delay(TimeSpan.FromMinutes(1), stoppingToken);   // the site starts first
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(RouteCheckDailyState.EveryMinutes));
        do
        {
            var (stored, error) = (0, (string?)null);
            // One airport that fails must not stop the others.
            foreach (var airport in airports.Open)
                try
                {
                    using var here = airports.Use(airport);
                    await using var scope = scopes.CreateAsyncScope();
                    var days = await scope.ServiceProvider.GetRequiredService<RouteCheckArchive>().CatchUpAsync(stoppingToken);
                    stored += days;
                    if (days > 0) log.LogInformation("[RouteCheck] {Icao}: {Count} days judged and kept", airport.Icao, days);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    error = ex.Message;
                    log.LogWarning(ex, "[RouteCheck] Daily check of {Icao} failed, next try in {Minutes} minutes", airport.Icao, RouteCheckDailyState.EveryMinutes);
                }
            (state.LastStored, state.LastError) = (stored, error);
            state.LastPassUtc = DateTimeOffset.UtcNow;
        }
        while (await timer.WaitForNextTickAsync(stoppingToken));
    }
}

using Microsoft.Extensions.Logging;

namespace Noise2Quite.Tracks;

/// <summary>Looks every few minutes at who flies around the airports recorded.</summary>
/// <param name="recorded">Asks the site which airports are recorded: only when no run has said it yet.</param>
/// <param name="requestsPerDay">What the key allows. One circle takes about 850 of them in winter: 288 looks, then one trace per aircraft.</param>
public sealed class SkyWatcher(AdsbLolApi api, ILookStore looks, TrackArea area, Func<CancellationToken, Task<IReadOnlyList<TrackedAirport>>> recorded, int requestsPerDay = SkyWatcher.PerCircle)
{
    public const int PerCircle = 1000;

    /// <summary>
    /// The first airport and those around it; the others too when the key allows it, else they wait for the archive.
    /// Null when there is nothing to look at, or when nobody is seen: that is a failure of the source, not an empty sky.</summary>
    public async Task<Look?> LookAsync(CancellationToken ct)
    {
        var airports = await looks.AirportsAsync(ct);
        if (airports is null) await looks.SaveAirportsAsync(airports = await recorded(ct), ct);
        if (airports.Count == 0) return null;

        var (utc, seen, watched) = (DateTime.MinValue, new List<SeenAircraft>(), new List<TrackedAirport>());
        foreach (var (lat, lon, radius, inside) in Looks.Circles(airports, area).Take(Math.Max(1, requestsPerDay / PerCircle)))
        {
            watched.AddRange(inside);
            var answer = await api.AroundAsync(lat, lon, radius, ct);
            if (answer.Aircraft.Count == 0) return null;
            utc = answer.Utc;
            seen.AddRange(answer.Aircraft);
        }
        var look = Looks.Of(utc, await looks.LastAsync(ct), seen, watched, area);
        await looks.SaveAsync(look, ct);
        return look;
    }
}

/// <summary>
/// The flights of the UTC day that has just ended, minutes after midnight, hours before its archive: the trace of each
/// aircraft that <see cref="SkyWatcher"/> saw. Only when nothing is missing; otherwise the archive is waited for.
/// </summary>
public sealed class QuickTraces(AdsbLolApi api, ILookStore looks, TrackArea area, ILogger log, TimeProvider? time = null)
{
    /// <summary>The API goes back 24 hours: started later, the first flights of the day would be lost.</summary>
    public static readonly TimeSpan Until = TimeSpan.FromMinutes(50);
    /// <summary>A reading takes as long as the pace of the API asks, about 45 minutes. Longer than this, the archive is not far.</summary>
    public static readonly TimeSpan Longest = TimeSpan.FromMinutes(90);
    /// <summary>A whole trace that ends this close to its reading may lack its last minutes.</summary>
    private const double UnfinishedSeconds = 45 * 60;
    /// <summary>A passage that starts or ends this close to the look tells of it.</summary>
    private const double CloseSeconds = 120;
    /// <summary>A free service: one request after the other, without hurry.</summary>
    public TimeSpan Pause { get; init; } = TimeSpan.FromMilliseconds(200);

    /// <param name="Aircraft">Seen near the airport without any doubt, of which <paramref name="Missing"/> have no flight at that moment.</param>
    public sealed record Flights(IReadOnlyList<FlightTrack> Tracks, int Aircraft, int Missing);

    /// <summary>The flights of each airport, in their order; null for one that has to wait for the archive. The journal says why.</summary>
    public async Task<IReadOnlyList<Flights?>> ReadAsync(DateOnly day, IReadOnlyList<TrackedAirport> airports, CancellationToken ct)
    {
        var none = new Flights?[airports.Count];
        var to   = day.AddDays(1).ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc);
        var now  = (time ?? TimeProvider.System).GetUtcNow().UtcDateTime;
        if (now < to || now - to > Until) return none;

        // The first look after midnight tells of the last minutes of the day.
        var all = (await looks.ReadAsync(day, ct)).Concat((await looks.ReadAsync(day.AddDays(1), ct)).OrderBy(l => l.Utc).Take(1)).OrderBy(l => l.Utc).ToList();
        var watched = new List<TrackedAirport>();
        // An airport that no look knows is not followed at all: nothing to say.
        foreach (var a in airports.Where(a => all.Count == 0 || all.Any(l => l.Airports.ContainsKey(a.Icao))))
            if (Looks.Hole(day, a.Icao, all) is var hole && hole <= Looks.MaxHole) watched.Add(a);
            else log.LogWarning("[Tracks] {Airport} {Day:yyyy-MM-dd}: nobody looked at the sky for {Minutes} minutes, so the archive is used.", a.Icao, day, (int)hole.TotalMinutes);
        if (watched.Count == 0) return none;

        IReadOnlyList<Flights> read;
        try { read = await ReadAsync(to.AddDays(-1), to, all, watched, ct); }
        catch (NotEnoughRequests ex)
        {
            log.LogWarning("[Tracks] {Day:yyyy-MM-dd}: {Traces} traces to read, but only {Left} requests left today at adsb.lol, so the archive is used.", day, ex.Needed, ex.Left);
            return none;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            log.LogWarning("[Tracks] {Day:yyyy-MM-dd}: the API of adsb.lol did not answer ({Why}), so the archive is used.", day, ex.Message);
            return none;
        }
        return airports.Select(a =>
        {
            if (watched.IndexOf(a) is var i && i < 0) return null;
            var flights = read[i];
            // One in twenty: the archive of a day can lack more. Where few aircraft come, none may be missing.
            if (flights.Missing * 20 <= flights.Aircraft) return flights;
            log.LogWarning("[Tracks] {Airport} {Day:yyyy-MM-dd}: {Missing} of {Aircraft} aircraft lack their flight in the API, so the archive is used.", a.Icao, day, flights.Missing, flights.Aircraft);
            return null;
        }).ToList();
    }

    internal sealed class NotEnoughRequests(int needed, int left) : Exception { public int Needed => needed; public int Left => left; }

    /// <summary>The flights between these two moments, for airports looked at all that time.</summary>
    internal async Task<IReadOnlyList<Flights>> ReadAsync(DateTime from, DateTime to, IReadOnlyList<Look> all, IReadOnlyList<TrackedAirport> airports, CancellationToken ct)
    {
        var (first, last) = (Unix(from), Unix(to));
        // In the order they came: the API forgets the first ones first, and has not yet the last minutes of the last ones.
        var order  = all.SelectMany(l => airports.Where(a => l.Airports.ContainsKey(a.Icao)).SelectMany(a => l.Airports[a.Icao].ToRead)).Distinct().ToList();
        var wanted = airports.Select(a => all.Where(l => l.Airports.ContainsKey(a.Icao)).SelectMany(l => l.Airports[a.Icao].ToRead).ToHashSet()).ToList();
        // At the very limits the flight may hold one point only, which is none.
        var near   = airports.Select(a => all.Where(l => l.Airports.ContainsKey(a.Icao) && Unix(l.Utc) > first + 60 && Unix(l.Utc) < last - 60)
            .SelectMany(l => l.Airports[a.Icao].Near.Select(id => (Id: id, Utc: Unix(l.Utc)))).ToLookup(x => x.Id, x => x.Utc)).ToList();
        var tracks  = airports.Select(_ => new List<FlightTrack>()).ToList();
        var missing = new int[airports.Count];

        double Now() => Unix((time ?? TimeProvider.System).GetUtcNow().UtcDateTime);
        var started = Now();
        for (var n = 0; n < order.Count; n++)
        {
            if (Now() - started > Longest.TotalSeconds) throw new TimeoutException($"{n} traces of {order.Count} in {Longest.TotalMinutes:0} minutes");
            if (api.Remaining is { } left && left < order.Count - n && n > 0) throw new NotEnoughRequests(order.Count - n, left);
            if (n > 0) await Task.Delay(Pause, ct);
            var trace = await api.TraceAsync(order[n], recent: false, ct);
            if (trace?.Points is [.., var end] && end.Utc < last && end.Utc > Now() - UnfinishedSeconds
                && await api.TraceAsync(order[n], recent: true, ct) is { } recent)
                trace = trace with
                {
                    Points = [.. trace.Points, .. recent.Points.Where(p => p.Utc > end.Utc)],
                    Callsigns = [.. trace.Callsigns, .. recent.Callsigns.Where(c => c.Utc > end.Utc)],
                };
            if (trace is not null) trace = trace with { Points = trace.Points.Where(p => p.Utc >= first && p.Utc < last).ToList() };
            for (var i = 0; i < airports.Count; i++)
            {
                if (!wanted[i].Contains(order[n])) continue;
                var found = trace is null ? [] : PassageFinder.Find(trace, airports[i].Icao, airports[i].Lat, airports[i].Lon, airports[i].ElevationM, area);
                tracks[i].AddRange(found);
                if (near[i][order[n]].Any(utc => !found.Any(t => t.StartUtc - CloseSeconds <= utc && t.EndUtc + CloseSeconds >= utc))) missing[i]++;
            }
        }
        return airports.Select((_, i) => new Flights(tracks[i].OrderBy(t => t.StartUtc).ToList(), near[i].Count, missing[i])).ToList();
    }

    private static double Unix(DateTime utc) => (utc - DateTime.UnixEpoch).TotalSeconds;
}

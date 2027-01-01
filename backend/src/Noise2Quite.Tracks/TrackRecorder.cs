using System.Globalization;
using System.IO.Compression;
using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Logging;
using Noise2Quite.Api.Common;

namespace Noise2Quite.Tracks;

/// <summary>
/// Takes the traffic of past days near some airports from the archives of adsb.lol. The archive of a day is read once
/// for all of them: it is the download that takes time.
/// </summary>
/// <param name="airport">When none is given.</param>
public sealed partial class TrackRecorder(HttpClient http, ILogger log, TrackedAirport airport, TrackArea area)
{
    /// <summary>Positions are 10 to 30 s apart in the heatmap: look a little further than what is kept.</summary>
    private const double MarginKm = 5, MarginFt = 1500;

    /// <summary>The heatmap files at the end of the archive took 0.84 GB in December 2026.</summary>
    public long HeatmapBytes { get; init; } = 1_000_000_000;
    public TimeSpan? RetryDelay { get; init; }
    /// <summary>Type and registration of an aircraft: the snapshots do not have them.</summary>
    public Func<string, (string? Type, string? Registration)> Registry { get; init; } = _ => default;
    /// <summary>The day that has just ended, before its archive is published. Null: only the archives.</summary>
    public QuickTraces? Quick { get; init; }
    /// <summary>The weather of a day is there when it has a report of its last hour and a half.</summary>
    private static readonly TimeSpan WeatherUntil = TimeSpan.FromMinutes(90);

    /// <summary>
    /// Saves those of these days that are not in the store, or all of them <paramref name="again"/>.
    /// A day that fails does not stop the others.
    /// </summary>
    public Task SaveAsync(ITrackStore store, IEnumerable<DateOnly> days, bool again, IRunProgress? progress, CancellationToken ct)
        => SaveAsync(store, [airport], days, again, progress, ct);

    public async Task SaveAsync(ITrackStore store, IReadOnlyList<TrackedAirport> airports, IEnumerable<DateOnly> days, bool again, IRunProgress? progress, CancellationToken ct)
    {
        var missing = new List<(DateOnly Day, List<TrackedAirport> Airports)>();
        foreach (var day in days)
        {
            var without = new List<TrackedAirport>();
            foreach (var a in airports) if (again || !await store.HasAsync(a.Icao, day, ct)) without.Add(a);
            if (without.Count > 0) missing.Add((day, without));
        }
        progress?.Plan(missing.Sum(m => m.Airports.Count));

        var errors = new List<Exception>();
        foreach (var (day, without) in missing)
        {
            progress?.Start(RunKind.Flights, day, without[0].Icao);
            // Asked again, a day is read in its archive, the only one that can add something.
            var all = again ? [] : await ReadQuicklyAsync(day, without, ct);
            var left = without.Where(a => !all.ContainsKey(a.Icao)).ToList();
            Exception? failure = null;
            try { if (left.Count > 0 && await ReadAsync(day, left, ct) is { } read) foreach (var (a, r) in left.Zip(read)) all[a.Icao] = r; }
            catch (Exception ex) when (!ct.IsCancellationRequested) { failure = ex; }

            foreach (var (a, i) in without.Select((a, i) => (a, i)))
            {
                if (i > 0) progress?.Start(RunKind.Flights, day, a.Icao);
                var known = all.GetValueOrDefault(a.Icao);
                var error = known is null ? failure : known.Error;
                try
                {
                    if (error is null && known?.Day is { } read)
                    {
                        await store.SaveAsync(read, ct);
                        progress?.End(RunState.Done, read.Tracks.Count, (read.Rebuilt, read.Missing) switch
                        {
                            (> 0, > 0) => $"{read.Rebuilt} rebuilt, {read.Missing} aircraft without a track",
                            (> 0, _)   => $"{read.Rebuilt} rebuilt",
                            (_, > 0)   => $"{read.Missing} aircraft without a track",
                            _          => null,
                        });
                        continue;
                    }
                }
                catch (Exception ex) when (!ct.IsCancellationRequested) { error = ex; }
                if (error is null)
                {
                    log.LogWarning("[Tracks] The archive of {Day:yyyy-MM-dd} is not published.", day);
                    progress?.End(RunState.Skipped, 0, "The archive is not published.");
                    continue;
                }
                log.LogError(error, "[Tracks] {Airport} {Day:yyyy-MM-dd} failed; the next run tries again.", a.Icao, day);
                progress?.End(RunState.Failed, 0, error.Message);
                errors.Add(error);
            }
        }
        if (errors.Count > 0) throw new AggregateException($"{errors.Count} day(s) failed.", errors);
    }

    /// <summary>A day of one airport, or why it has none: the others are not concerned.</summary>
    public sealed record Read(TrackDay? Day, Exception? Error);

    /// <summary>The airports whose day is complete without its archive.</summary>
    private async Task<Dictionary<string, Read>> ReadQuicklyAsync(DateOnly day, IReadOnlyList<TrackedAirport> airports, CancellationToken ct)
    {
        var all = new Dictionary<string, Read>();
        if (Quick is null) return all;
        try
        {
            var flights = await Quick.ReadAsync(day, airports, ct);
            if (flights.All(f => f is null)) return all;
            var weather = await ReadWeatherAsync(airports, day, ct);
            foreach (var (a, f) in airports.Zip(flights))
            {
                if (f is null) continue;
                var reports = weather[a.Icao].ToList();
                if (reports.Count == 0 || reports.Max(r => r.Utc) < day.AddDays(1).ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc) - WeatherUntil)
                {
                    log.LogWarning("[Tracks] {Airport} {Day:yyyy-MM-dd}: the weather of the evening is not there yet, so the archive is used.", a.Icao, day);
                    continue;
                }
                log.LogInformation("[Tracks] {Airport} {Day:yyyy-MM-dd}: {Tracks} passages of {Kept} aircraft, from the API of adsb.lol; {Missing} aircraft missing.",
                    a.Icao, day, f.Tracks.Count, f.Tracks.Select(t => t.Icao24).Distinct().Count(), f.Missing);
                // Looked at all day long: no hour is a gap.
                all[a.Icao] = new Read(new TrackDay(a.Icao, day, "api.adsb.lol", Enumerable.Repeat(360, 24).ToArray(), reports, f.Tracks, f.Missing, 0), null);
            }
        }
        catch (Exception ex) when (!ct.IsCancellationRequested) { log.LogWarning("[Tracks] {Day:yyyy-MM-dd}: the API of adsb.lol did not answer ({Why}), so the archive is used.", day, ex.Message); }
        return all;
    }

    /// <summary>What is gathered for one airport while the archive goes by.</summary>
    private sealed class Place(TrackedAirport airport, List<WeatherReport> weather)
    {
        public TrackedAirport      Airport  { get; } = airport;
        public List<WeatherReport> Weather  { get; } = weather;
        public HashSet<string>     Aircraft { get; } = [];
        public SnapshotTraces      Seen     { get; } = new();
        public List<FlightTrack>   Tracks   { get; } = [];
        public HashSet<string>     Left     { get; set; } = [];
    }

    /// <summary>Null when the archive is not published, or not completely.</summary>
    public async Task<TrackDay?> ReadAsync(DateOnly day, CancellationToken ct)
    {
        if (await ReadAsync(day, [airport], ct) is not [var read]) return null;
        if (read.Error is { } error) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Throw(error);
        return read.Day;
    }

    /// <summary>One answer for each airport, in their order. Null when the archive is not published, or not completely.</summary>
    public async Task<IReadOnlyList<Read>?> ReadAsync(DateOnly day, IReadOnlyList<TrackedAirport> airports, CancellationToken ct)
    {
        if (await ReadsbArchive.FindAsync(http, log, day, ct, RetryDelay) is not { } archive) return null;

        // The weather first: it fails sooner than 3 GB, and an airport without any must not have them read every night.
        var (places, refused) = (new List<Place>(), new Dictionary<string, Exception>());
        var weather = await ReadWeatherAsync(airports, day, ct);
        foreach (var a in airports)
            if (weather[a.Icao].ToList() is { Count: > 0 } reports) places.Add(new Place(a, reports));
            else refused[a.Icao] = new InvalidDataException($"No weather report on {day:yyyy-MM-dd}.");
        if (places.Count == 0) return airports.Select(a => new Read(null, refused[a.Icao])).ToList();
        if (await FindAircraftAsync(archive, places, ct) is not { } snapshots) return null;

        foreach (var p in places) p.Left = [.. p.Aircraft];
        var started = false;
        await foreach (var file in archive.ReadAsync(0, ct))
        {
            if (started && file.Name.Contains("heatmap/")) break;
            started |= file.Name.Contains("traces/");
            if (TraceName().Match(file.Name) is not { Success: true } name) continue;
            var wanted = places.Where(p => p.Left.Remove(name.Groups[1].Value)).ToList();
            if (wanted.Count == 0) continue;

            await using var data = new GZipStream(file.Content, CompressionMode.Decompress);
            using var json = await JsonDocument.ParseAsync(data, cancellationToken: ct);
            var trace = TraceFile.Read(name.Groups[1].Value, json.RootElement);
            foreach (var p in wanted) p.Tracks.AddRange(PassagesOf(trace, p.Airport));
            if (places.All(p => p.Left.Count == 0)) break;
        }
        return airports.Select(a =>
        {
            if (refused.TryGetValue(a.Icao, out var why)) return new Read(null, why);
            try { return new Read(Close(places.First(p => p.Airport.Icao == a.Icao), day, archive.Name, snapshots), null); }
            catch (InvalidDataException ex) { return new Read(null, ex); }
        }).ToList();
    }

    private List<FlightTrack> PassagesOf(AircraftTrace trace, TrackedAirport a) => PassageFinder.Find(trace, a.Icao, a.Lat, a.Lon, a.ElevationM, area);

    private TrackDay Close(Place p, DateOnly day, string archive, int[] snapshots)
    {
        var (aircraft, left, tracks) = (p.Aircraft, p.Left, p.Tracks);
        // One or two is usual; the archive of 18 December 2026 lacks 21 of 191. More than a quarter means
        // that the archive was not understood: better no day than a false one.
        if (left.Count > 5 && left.Count > aircraft.Count / 4)
            throw new InvalidDataException($"{archive}: {left.Count} of {aircraft.Count} aircraft have no trace.");

        // A trace can also be there without some of the flights: every aircraft is compared with the snapshots.
        var (rebuilt, missing) = (0, 0);
        var recorded = tracks.ToLookup(t => t.Icao24);
        foreach (var icao24 in aircraft)
        {
            var (type, registration) = Registry(icao24);
            if (p.Seen.Of(icao24, type, registration) is not { } trace) { if (left.Contains(icao24)) missing++; continue; }
            foreach (var passage in PassagesOf(trace, p.Airport))
            {
                if (recorded[icao24].Any(t => t.StartUtc <= passage.EndUtc && t.EndUtc >= passage.StartUtc)) continue;
                passage.Rebuilt = true;
                tracks.Add(passage);
                rebuilt++;
            }
        }
        log.LogInformation("[Tracks] {Airport} {Day:yyyy-MM-dd}: {Tracks} passages of {Kept} aircraft; {Seen} aircraft looked at, {NoTrace} without a trace: {Rebuilt} passages rebuilt, {Missing} aircraft missing.",
            p.Airport.Icao, day, tracks.Count, tracks.Select(t => t.Icao24).Distinct().Count(), aircraft.Count, left.Count, rebuilt, missing);
        return new TrackDay(p.Airport.Icao, day, archive, snapshots, p.Weather, tracks.OrderBy(t => t.StartUtc).ToList(), missing, rebuilt);
    }

    [GeneratedRegex(@"traces/../trace_full_([0-9a-f]{6})\.json$")] private static partial Regex TraceName();

    /// <summary>
    /// Aircraft that came near each airport, and the snapshots received in each hour. The heatmap is
    /// at the end of the archive or, some days, at its start: look there before reading everything.
    /// </summary>
    private async Task<int[]?> FindAircraftAsync(ReadsbArchive archive, List<Place> places, CancellationToken ct)
    {
        foreach (var (from, onlyIfFirst) in new[] { (0, true), (Math.Max(0, archive.Length - HeatmapBytes), false), (0L, false) })
        {
            var (snapshots, first, files) = (new int[24], true, 0);
            await foreach (var file in archive.ReadAsync(from, ct))
            {
                var heatmap = file.Name.Contains("heatmap/");
                // Starting among the heatmap files means that some of them were jumped over.
                if (first && heatmap && from > 0) break;
                if (onlyIfFirst && !heatmap && file.Size > 0) break;
                first = false;
                if (!heatmap && files > 0) break;
                if (!heatmap || file.Size == 0) continue;
                files++;
                foreach (var time in await Heatmap.ReadAsync(file.Content, Look, Name, ct)) snapshots[time.Hour]++;
            }
            if (files > 0) return snapshots;

            void Look(uint address, TracePoint p)
            {
                foreach (var place in places)
                {
                    if (Math.Abs(p.Lat - place.Airport.Lat) >= 1) continue;
                    var km = Geo.HaversineKm(place.Airport.Lat, place.Airport.Lon, p.Lat, p.Lon);
                    if (km > area.TrackRadiusKm + MarginKm) continue;
                    var icao24 = address.ToString("x6");
                    place.Seen.Add(icao24, p);
                    if (p.PressureFt <= area.MaxAltitudeFt + MarginFt && km <= area.RadiusKm + MarginKm) place.Aircraft.Add(icao24);
                }
            }
            void Name(uint address, double utc, string callsign)
            {
                var icao24 = address.ToString("x6");
                foreach (var place in places) place.Seen.Name(icao24, utc, callsign);
            }
        }
        log.LogWarning("[Tracks] {Archive} has no heatmap: probably still being published.", archive.Name);
        return null;
    }

    /// <summary>
    /// METAR of the day, from the public archive of Iowa State University. One request for all the airports: a second
    /// one just after the first is refused.
    /// </summary>
    private async Task<ILookup<string, WeatherReport>> ReadWeatherAsync(IReadOnlyList<TrackedAirport> airports, DateOnly day, CancellationToken ct)
    {
        var next = day.AddDays(1);
        var address = "https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?data=metar&tz=Etc/UTC"
            + $"&format=onlycomma&latlon=no&report_type=3&report_type=4{string.Concat(airports.Select(a => $"&station={a.Icao}"))}"
            + $"&year1={day.Year}&month1={day.Month}&day1={day.Day}&year2={next.Year}&month2={next.Month}&day2={next.Day}";
        string csv;
        for (var attempt = 1; ; attempt++)
            try { csv = await http.GetStringAsync(address, ct); break; }
            catch (HttpRequestException ex) when (attempt < 4 && ex.StatusCode is HttpStatusCode.TooManyRequests or HttpStatusCode.ServiceUnavailable)
            {
                await Task.Delay((RetryDelay ?? TimeSpan.FromSeconds(10)) * attempt, ct);
            }
        return csv.Split('\n').Select(l => l.Trim().Split(',', 3)).Where(c => c.Length == 3 && airports.Any(a => a.Icao == c[0]))
            .ToLookup(c => c[0], c => new WeatherReport(DateTime.ParseExact(c[1], "yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal), c[2]));
    }
}

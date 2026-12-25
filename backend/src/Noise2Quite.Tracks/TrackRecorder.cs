using System.Globalization;
using System.IO.Compression;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Logging;
using Noise2Quite.Api.Common;

namespace Noise2Quite.Tracks;

/// <summary>Takes the traffic of past days near an airport from the archives of adsb.lol.</summary>
public sealed partial class TrackRecorder(HttpClient http, ILogger log, TrackedAirport airport, TrackArea area)
{
    /// <summary>Positions are 10 to 30 s apart in the heatmap: look a little further than what is kept.</summary>
    private const double MarginKm = 5, MarginFt = 1500;

    /// <summary>The heatmap files at the end of the archive took 0.84 GB in December 2026.</summary>
    public long HeatmapBytes { get; init; } = 1_000_000_000;
    public TimeSpan? RetryDelay { get; init; }
    /// <summary>Type and registration of an aircraft: the snapshots do not have them.</summary>
    public Func<string, (string? Type, string? Registration)> Registry { get; init; } = _ => default;

    /// <summary>
    /// Saves those of these days that are not in the store, or all of them <paramref name="again"/>.
    /// A day that fails does not stop the others.
    /// </summary>
    public async Task SaveAsync(ITrackStore store, IEnumerable<DateOnly> days, bool again, IRunProgress? progress, CancellationToken ct)
    {
        var missing = new List<DateOnly>();
        foreach (var day in days)
            if (again || !await store.HasAsync(airport.Icao, day, ct)) missing.Add(day);
        progress?.Plan(missing.Count);

        var errors = new List<Exception>();
        foreach (var day in missing)
        {
            progress?.Start(RunKind.Flights, day);
            try
            {
                if (await ReadAsync(day, ct) is { } read)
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
                log.LogWarning("[Tracks] The archive of {Day:yyyy-MM-dd} is not published.", day);
                progress?.End(RunState.Skipped, 0, "The archive is not published.");
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                log.LogError(ex, "[Tracks] {Day:yyyy-MM-dd} failed; the next run tries again.", day);
                progress?.End(RunState.Failed, 0, ex.Message);
                errors.Add(ex);
            }
        }
        if (errors.Count > 0) throw new AggregateException($"{errors.Count} day(s) failed.", errors);
    }

    /// <summary>Null when the archive is not published, or not completely.</summary>
    public async Task<TrackDay?> ReadAsync(DateOnly day, CancellationToken ct)
    {
        if (await ReadsbArchive.FindAsync(http, log, day, ct, RetryDelay) is not { } archive) return null;
        var weather = await ReadWeatherAsync(day, ct);           // first: it fails sooner than 3 GB
        if (await FindAircraftAsync(archive, ct) is not var (aircraft, seen, snapshots)) return null;

        var tracks = new List<FlightTrack>();
        var left   = new HashSet<string>(aircraft);
        var started = false;
        await foreach (var file in archive.ReadAsync(0, ct))
        {
            if (started && file.Name.Contains("heatmap/")) break;
            started |= file.Name.Contains("traces/");
            if (TraceName().Match(file.Name) is not { Success: true } name || !left.Remove(name.Groups[1].Value)) continue;

            await using var data = new GZipStream(file.Content, CompressionMode.Decompress);
            using var json = await JsonDocument.ParseAsync(data, cancellationToken: ct);
            tracks.AddRange(PassageFinder.Find(TraceFile.Read(name.Groups[1].Value, json.RootElement),
                airport.Icao, airport.Lat, airport.Lon, airport.ElevationM, area));
            if (left.Count == 0) break;
        }
        // One or two is usual; the archive of 18 December 2026 lacks 21 of 191. More than a quarter means
        // that the archive was not understood: better no day than a false one.
        if (left.Count > 5 && left.Count > aircraft.Count / 4)
            throw new InvalidDataException($"{archive.Name}: {left.Count} of {aircraft.Count} aircraft have no trace.");

        // A trace can also be there without some of the flights: every aircraft is compared with the snapshots.
        var (rebuilt, missing) = (0, 0);
        var recorded = tracks.ToLookup(t => t.Icao24);
        foreach (var icao24 in aircraft)
        {
            var (type, registration) = Registry(icao24);
            if (seen.Of(icao24, type, registration) is not { } trace) { if (left.Contains(icao24)) missing++; continue; }
            foreach (var passage in PassageFinder.Find(trace, airport.Icao, airport.Lat, airport.Lon, airport.ElevationM, area))
            {
                if (recorded[icao24].Any(t => t.StartUtc <= passage.EndUtc && t.EndUtc >= passage.StartUtc)) continue;
                passage.Rebuilt = true;
                tracks.Add(passage);
                rebuilt++;
            }
        }
        log.LogInformation("[Tracks] {Day:yyyy-MM-dd}: {Tracks} passages of {Kept} aircraft; {Seen} aircraft looked at, {NoTrace} without a trace: {Rebuilt} passages rebuilt, {Missing} aircraft missing.",
            day, tracks.Count, tracks.Select(t => t.Icao24).Distinct().Count(), aircraft.Count, left.Count, rebuilt, missing);
        return new TrackDay(airport.Icao, day, archive.Name, snapshots, weather, tracks.OrderBy(t => t.StartUtc).ToList(), missing, rebuilt);
    }

    [GeneratedRegex(@"traces/../trace_full_([0-9a-f]{6})\.json$")] private static partial Regex TraceName();

    /// <summary>
    /// Aircraft that came near the airport, and the snapshots received in each hour. The heatmap is
    /// at the end of the archive or, some days, at its start: look there before reading everything.
    /// </summary>
    private async Task<(HashSet<string> Aircraft, SnapshotTraces Seen, int[] Snapshots)?> FindAircraftAsync(ReadsbArchive archive, CancellationToken ct)
    {
        foreach (var (from, onlyIfFirst) in new[] { (0, true), (Math.Max(0, archive.Length - HeatmapBytes), false), (0L, false) })
        {
            var (aircraft, seen, snapshots, first, files) = (new HashSet<string>(), new SnapshotTraces(), new int[24], true, 0);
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
                foreach (var time in await Heatmap.ReadAsync(file.Content, Look, (address, utc, callsign) => seen.Name(address.ToString("x6"), utc, callsign), ct)) snapshots[time.Hour]++;
            }
            if (files > 0) return (aircraft, seen, snapshots);

            void Look(uint address, TracePoint p)
            {
                if (Math.Abs(p.Lat - airport.Lat) >= 1) return;
                var km = Geo.HaversineKm(airport.Lat, airport.Lon, p.Lat, p.Lon);
                if (km > area.TrackRadiusKm + MarginKm) return;
                var icao24 = address.ToString("x6");
                seen.Add(icao24, p);
                if (p.PressureFt <= area.MaxAltitudeFt + MarginFt && km <= area.RadiusKm + MarginKm) aircraft.Add(icao24);
            }
        }
        log.LogWarning("[Tracks] {Archive} has no heatmap: probably still being published.", archive.Name);
        return null;
    }

    /// <summary>METAR of the day, from the public archive of Iowa State University.</summary>
    private async Task<List<WeatherReport>> ReadWeatherAsync(DateOnly day, CancellationToken ct)
    {
        var next = day.AddDays(1);
        var csv  = await http.GetStringAsync("https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?data=metar&tz=Etc/UTC"
            + $"&format=onlycomma&latlon=no&report_type=3&report_type=4&station={airport.Icao}"
            + $"&year1={day.Year}&month1={day.Month}&day1={day.Day}&year2={next.Year}&month2={next.Month}&day2={next.Day}", ct);
        var reports = csv.Split('\n').Select(l => l.Trim().Split(',', 3)).Where(c => c.Length == 3 && c[0] == airport.Icao)
            .Select(c => new WeatherReport(DateTime.ParseExact(c[1], "yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal), c[2])).ToList();
        return reports.Count > 0 ? reports : throw new InvalidDataException($"No weather report on {day:yyyy-MM-dd}.");
    }
}

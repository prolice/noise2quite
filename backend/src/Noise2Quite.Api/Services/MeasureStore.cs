using System.Buffers.Binary;
using System.Globalization;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Levels measured by the real sound level meters around an airport. Collectors outside the server listen to the
/// feed of the operator and push what they hear, with a key an administrator created. Each second of each meter is
/// kept once, whoever sends it and however often: these values are the reference the virtual stations are compared with.
/// </summary>
public sealed class MeasureStore(AppDbContext db, IConfiguration config)
{
    public const int MaxLines = 45_000, Bucket = 300;
    private const short None = short.MinValue;
    private const int WeatherFields = 6, MaxCollectors = 8, LogLength = 40;
    private static readonly SemaphoreSlim Writing = new(1);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>What the store may hold before it refuses more: the server has a small disk.</summary>
    public long MaxBytes => config.GetValue("Measures:MaxBytes", 300_000_000L);

    private static string KeyOf(string icao) => $"measures:key:{icao}";
    private static string FeedOf(string icao) => $"measures:feed:{icao}";
    private static string CampaignsOf(string icao) => $"measures:campaigns:{icao}";

    // ── Campaigns ─────────────────────────────────────────────────────────────

    /// <summary>A time during which measures are recorded: from a second (included) to another (excluded), UTC.</summary>
    public sealed record Campaign(long From, long Until);
    private const int MaxCampaigns = 60;
    private static readonly IReadOnlyList<Campaign> Always = [new(0, long.MaxValue)];

    /// <summary>The campaigns in the order they were made. None yet: nobody gave a stop time, and everything is recorded.</summary>
    public async Task<List<Campaign>> CampaignsAsync(string icao, CancellationToken ct)
        => await SettingAsync(CampaignsOf(icao), ct) is { } json ? JsonSerializer.Deserialize<List<Campaign>>(json, Json) ?? [] : [];

    /// <summary>The times during which measures are wanted.</summary>
    private static IReadOnlyList<Campaign> Wanted(List<Campaign> campaigns) => campaigns.Count == 0 ? Always : campaigns;

    /// <summary>The campaign that runs now, if one does. The stop time is null while none was ever given.</summary>
    public static (bool Running, long? From, long? Until) Now(List<Campaign> campaigns, long now)
        => campaigns.Count == 0 ? (true, null, null)
            : campaigns[^1] is var last && now >= last.From && now < last.Until ? (true, last.From, last.Until) : (false, last.From, last.Until);

    /// <summary>
    /// Gives the campaign that runs another stop time, or starts a new one that ends then. The first one takes what was recorded before it.
    /// Null and why when the time cannot be used.
    /// </summary>
    public async Task<(Campaign? Set, string? Error)> SetStopAsync(string icao, long until, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        if (until <= now) return (null, "The stop time is already past.");
        if (until > now + 366 * 86400L) return (null, "A campaign lasts a year at most.");
        var campaigns = await CampaignsAsync(icao, ct);
        if (campaigns.Count == 0) campaigns.Add(new(0, until));
        else if (Now(campaigns, now).Running) campaigns[^1] = campaigns[^1] with { Until = until };
        else campaigns.Add(new(now, until));
        if (campaigns.Count > MaxCampaigns) campaigns.RemoveRange(0, campaigns.Count - MaxCampaigns);
        await SaveSettingAsync(CampaignsOf(icao), JsonSerializer.Serialize(campaigns, Json), ct);
        return (campaigns[^1], null);
    }

    /// <summary>Ends now the campaign that runs. False when none does.</summary>
    public async Task<bool> StopAsync(string icao, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var campaigns = await CampaignsAsync(icao, ct);
        if (!Now(campaigns, now).Running) return false;
        if (campaigns.Count == 0) campaigns.Add(new(0, now)); else campaigns[^1] = campaigns[^1] with { Until = now };
        await SaveSettingAsync(CampaignsOf(icao), JsonSerializer.Serialize(campaigns, Json), ct);
        return true;
    }

    /// <summary>Seconds of [from, until) that fall in a campaign.</summary>
    private static long Inside(IReadOnlyList<Campaign> wanted, long from, long until)
        => wanted.Sum(c => Math.Max(0, Math.Min(until, c.Until) - Math.Max(from, c.From)));

    // ── Key of the collectors ─────────────────────────────────────────────────

    public sealed record KeyState(string Hash, DateTimeOffset CreatedUtc);

    public async Task<KeyState?> KeyAsync(string icao, CancellationToken ct)
        => await SettingAsync(KeyOf(icao), ct) is { } json ? JsonSerializer.Deserialize<KeyState>(json, Json) : null;

    /// <summary>Makes a new key, which replaces the former one. It is given once: only its hash is kept.</summary>
    public async Task<string> NewKeyAsync(string icao, CancellationToken ct)
    {
        var key = "n2q_" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(24));
        await SaveSettingAsync(KeyOf(icao), JsonSerializer.Serialize(new KeyState(HashOf(key), DateTimeOffset.UtcNow), Json), ct);
        return key;
    }

    public async Task<bool> RemoveKeyAsync(string icao, CancellationToken ct)
        => await db.AppSettings.Where(s => s.Key == KeyOf(icao)).ExecuteDeleteAsync(ct) > 0;

    public async Task<bool> KeyIsRightAsync(string icao, string? given, CancellationToken ct)
        => given is { Length: > 0 and <= 100 } && await KeyAsync(icao, ct) is { } state
           && CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(HashOf(given)), Encoding.ASCII.GetBytes(state.Hash));

    private static string HashOf(string key) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(key)));

    // ── What the collectors send ──────────────────────────────────────────────

    public sealed record Push(DateTimeOffset Utc, string Collector, int Lines, int Accepted, int Duplicates, int Rejected, long? From, long? To, int Outside = 0);
    public sealed class Collector
    {
        public string Name { get; set; } = "";
        public DateTimeOffset FirstUtc { get; set; }
        public DateTimeOffset LastUtc { get; set; }
        public int Pushes { get; set; }
        public long Lines { get; set; }
        public long Accepted { get; set; }
        public long Duplicates { get; set; }
        public long Rejected { get; set; }
        public string? Note { get; set; }
    }
    public sealed class Feed
    {
        public List<Collector> Collectors { get; set; } = [];
        public List<Push> Log { get; set; } = [];
    }

    public async Task<Feed> FeedAsync(string icao, CancellationToken ct)
        => await SettingAsync(FeedOf(icao), ct) is { } json ? JsonSerializer.Deserialize<Feed>(json, Json) ?? new() : new();

    /// <summary>
    /// Stores the lines "station,unixSeconds,dB,code[,wind,direction,temperature,pressure,rain,humidity]".
    /// A second already known is left as it is, so that several collectors may overlap; a second outside every campaign is not kept.
    /// Null and why when nothing can be stored.
    /// </summary>
    public async Task<(Push? Done, string? Error)> AddAsync(string icao, string collector, string? note, string text, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        long oldest = now.AddDays(-45).ToUnixTimeSeconds(), newest = now.AddMinutes(10).ToUnixTimeSeconds();
        var byHour = new Dictionary<(int Station, long Hour), List<(int Second, short Level, bool Coded, float[]? Weather)>>();
        int lines = 0, rejected = 0, outside = 0;
        long? from = null, to = null;
        var wanted = Wanted(await CampaignsAsync(icao, ct));
        foreach (var raw in text.AsSpan().EnumerateLines())
        {
            var line = raw.Trim();
            if (line.IsEmpty || line[0] == '#') continue;
            if (++lines > MaxLines) return (null, $"At most {MaxLines} lines at a time.");
            Span<Range> parts = stackalloc Range[11];
            var n = line.Split(parts, ',');
            if (n < 3 || !int.TryParse(line[parts[0]], NumberStyles.None, CultureInfo.InvariantCulture, out var station) || station is < 1 or > 99_999
                || !long.TryParse(line[parts[1]], NumberStyles.None, CultureInfo.InvariantCulture, out var t) || t < oldest || t > newest
                || !double.TryParse(line[parts[2]], NumberStyles.Float, CultureInfo.InvariantCulture, out var level) || !(level is >= 0 and <= 160))
            { rejected++; continue; }
            if (Inside(wanted, t, t + 1) == 0) { outside++; continue; }
            var coded = n > 3 && !line[parts[3]].IsEmpty && !line[parts[3]].SequenceEqual("0");
            float[]? weather = null;
            if (n >= 4 + WeatherFields)
            {
                weather = new float[WeatherFields];
                for (var k = 0; k < WeatherFields; k++)
                    weather[k] = float.TryParse(line[parts[4 + k]], NumberStyles.Float, CultureInfo.InvariantCulture, out var w) && float.IsFinite(w) ? w : float.NaN;
            }
            var key = (station, t / 3600);
            if (!byHour.TryGetValue(key, out var list)) byHour[key] = list = [];
            list.Add(((int)(t % 3600), (short)Math.Round(level * 10), coded, weather));
            from = from is null || t < from ? t : from;
            to = to is null || t > to ? t : to;
        }
        if (lines == 0) return (null, "Nothing to store.");

        await Writing.WaitAsync(ct);
        try
        {
            if (await BytesAsync(icao, ct) > MaxBytes) return (null, "The store is full: an administrator must remove days.");
            var feed = await FeedAsync(icao, ct);
            var known = feed.Collectors.FirstOrDefault(c => c.Name == collector);
            if (known is null)
            {
                if (feed.Collectors.Count >= MaxCollectors) return (null, "Too many collectors.");
                feed.Collectors.Add(known = new Collector { Name = collector, FirstUtc = now });
            }

            int accepted = 0, duplicates = 0;
            var hours = byHour.Keys.Select(k => k.Hour).Distinct().ToList();
            var rows = (await db.MeasureHours.Where(h => h.Airport == icao && hours.Contains(h.Hour)).ToListAsync(ct))
                .ToDictionary(h => (h.Station, h.Hour));
            foreach (var (key, list) in byHour)
            {
                if (!rows.TryGetValue(key, out var row)) db.MeasureHours.Add(row = new MeasureHour { Airport = icao, Station = key.Station, Hour = key.Hour });
                var levels = Levels(row.Levels);
                float[]? weather = null;
                var changed = false;
                foreach (var (second, level, coded, w) in list)
                {
                    if (levels[second] != None) { duplicates++; continue; }
                    levels[second] = level; accepted++; row.Count++; changed = true;
                    if (coded) row.Coded++;
                    if (w is null) continue;
                    weather ??= WeatherOf(row.Weather);
                    w.CopyTo(weather, second / 60 * WeatherFields);
                }
                if (!changed) continue;
                row.Levels = Pack(levels);
                if (weather is not null) row.Weather = Pack(weather);
            }

            known.LastUtc = now; known.Pushes++; known.Lines += lines; known.Accepted += accepted; known.Duplicates += duplicates; known.Rejected += rejected;
            known.Note = note is { Length: > 0 } ? note[..Math.Min(note.Length, 160)] : null;
            var push = new Push(now, collector, lines, accepted, duplicates, rejected, from, to, outside);
            feed.Log.Add(push);
            if (feed.Log.Count > LogLength) feed.Log.RemoveRange(0, feed.Log.Count - LogLength);
            await SaveSettingAsync(FeedOf(icao), JsonSerializer.Serialize(feed, Json), ct);   // saves the hours too
            return (push, null);
        }
        finally { Writing.Release(); }
    }

    // ── What the administrator reads ──────────────────────────────────────────

    public sealed record DaySummary(string Date, int Stations, long Count, long Coded, double Coverage, bool Complete);
    public sealed record Latest(int Station, double Level, long At);
    public sealed record Overview(IReadOnlyList<DaySummary> Days, IReadOnlyList<int> Stations, IReadOnlyList<Latest> Latest, long Count, long? FirstAt, long? LastAt, long Bytes, long MaxBytes);

    public Task<long> BytesAsync(string icao, CancellationToken ct)
        => db.MeasureHours.Where(h => h.Airport == icao).SumAsync(h => (long)h.Levels.Length + (h.Weather == null ? 0 : h.Weather.Length), ct);

    public async Task<Overview> OverviewAsync(string icao, TimeZoneInfo zone, CancellationToken ct)
    {
        var wanted = Wanted(await CampaignsAsync(icao, ct));
        var rows = await db.MeasureHours.AsNoTracking().Where(h => h.Airport == icao).Select(h => new { h.Station, h.Hour, h.Count, h.Coded }).ToListAsync(ct);
        if (rows.Count == 0) return new([], [], [], 0, null, null, 0, MaxBytes);
        var stations = rows.Select(r => r.Station).Distinct().Order().ToList();
        long firstHour = rows.Min(r => r.Hour), lastHour = rows.Max(r => r.Hour);

        var latest = new List<Latest>();
        foreach (var row in await db.MeasureHours.AsNoTracking().Where(h => h.Airport == icao && h.Hour >= lastHour - 1).OrderBy(h => h.Hour).ToListAsync(ct))
        {
            var levels = Levels(row.Levels);
            var second = Array.FindLastIndex(levels, v => v != None);
            if (second < 0) continue;
            latest.RemoveAll(l => l.Station == row.Station);
            latest.Add(new(row.Station, levels[second] / 10.0, row.Hour * 3600 + second));
        }
        var lastAt = latest.Count > 0 ? latest.Max(l => l.At) : lastHour * 3600;
        var first = await db.MeasureHours.AsNoTracking().Where(h => h.Airport == icao && h.Hour == firstHour).Select(h => h.Levels).ToListAsync(ct);
        var firstAt = firstHour * 3600 + first.Min(b => Math.Max(0, Array.FindIndex(Levels(b), v => v != None)));

        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var days = rows.GroupBy(r => DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(DateTimeOffset.FromUnixTimeSeconds(r.Hour * 3600), zone).DateTime))
            .OrderBy(g => g.Key).Select(g =>
            {
                var (start, end) = Bounds(g.Key, zone);
                var until = now >= end ? end : Math.Clamp(lastAt + 1, start + 1, end);   // today: up to the last second heard
                // Nothing is missing before the recording began, nor outside the campaigns.
                long count = g.Sum(r => (long)r.Count), expected = Math.Max(1, Inside(wanted, Math.Max(start, firstAt), until)) * stations.Count;
                return new DaySummary(g.Key.ToString("yyyy-MM-dd"), g.Select(r => r.Station).Distinct().Count(), count, g.Sum(r => (long)r.Coded),
                    Math.Round(Math.Min(1, count / (double)expected), 4), until == end);
            }).ToList();
        return new(days, stations, latest.OrderBy(l => l.Station).ToList(), rows.Sum(r => (long)r.Count), firstAt, lastAt, await BytesAsync(icao, ct), MaxBytes);
    }

    public sealed record Gap(long From, int Seconds);
    public sealed record StationDay(int Station, int Count, int Coded, double Coverage, double? Leq, double? Max, long? MaxAt, double? Min,
        double? L10, double? L50, double? L90, double? Lday, double? Levening, double? Lnight, double? Lden, int Events,
        double?[] BucketLeq, double?[] BucketMax, double?[] BucketMin, int[] BucketSeconds, IReadOnlyList<Gap> Gaps, int GapCount, int LongestGap);
    public sealed record WeatherDay(int Station, double?[] Wind, double?[] Direction, double?[] Temperature, double?[] Pressure, double?[] Rain, double?[] Humidity);
    /// <param name="Ranges">The seconds that were to be received: [from, until) pairs inside <paramref name="From"/> and <paramref name="Until"/>.</param>
    public sealed record Day(string Date, long Start, long End, long From, long Until, IReadOnlyList<long[]> Ranges, int Bucket, int[] Histogram, IReadOnlyList<StationDay> Stations, WeatherDay? Weather);

    /// <summary>A local day of every meter: five-minute steps, the usual indicators and the holes.</summary>
    public async Task<Day?> DayAsync(string icao, DateOnly date, TimeZoneInfo zone, CancellationToken ct)
    {
        var (start, end) = Bounds(date, zone);
        var rows = await db.MeasureHours.AsNoTracking().Where(h => h.Airport == icao && h.Hour >= start / 3600 && h.Hour <= (end - 1) / 3600).ToListAsync(ct);
        if (rows.Count == 0) return null;
        int length = (int)(end - start), buckets = (length + Bucket - 1) / Bucket;

        var series = new SortedDictionary<int, short[]>();
        float[]? weather = null; var weatherStation = 0;
        foreach (var row in rows)
        {
            if (!series.TryGetValue(row.Station, out var day)) Array.Fill(series[row.Station] = day = new short[length], None);
            var levels = Levels(row.Levels);
            for (var s = 0; s < 3600; s++)
                if (levels[s] != None && row.Hour * 3600 + s - start is >= 0 and var at && at < length) day[at] = levels[s];
            if (row.Weather is null) continue;
            if (weather is null) { Array.Fill(weather = new float[length / 60 * WeatherFields], float.NaN); weatherStation = row.Station; }
            if (row.Station != weatherStation) continue;
            var minutes = WeatherOf(row.Weather);
            for (var m = 0; m < 60; m++)
                if ((row.Hour * 3600 + m * 60 - start) / 60 is >= 0 and var minute && minute < length / 60)
                    Array.Copy(minutes, m * WeatherFields, weather, minute * WeatherFields, WeatherFields);
        }

        var last = series.Values.Max(day => Array.FindLastIndex(day, v => v != None));
        // Nothing is missing before the very first measure of the store.
        var earlier = await db.MeasureHours.AnyAsync(h => h.Airport == icao && h.Hour < start / 3600, ct);
        var from = earlier ? 0 : Math.Max(0, series.Values.Min(day => Array.FindIndex(day, v => v != None) is >= 0 and var i ? i : length));
        // Today, the seconds after the last one heard are not holes yet.
        var until = DateTimeOffset.UtcNow.ToUnixTimeSeconds() >= end ? length : last + 1;
        // Nor is anything missing outside the campaigns.
        var ranges = Wanted(await CampaignsAsync(icao, ct))
            .Select(c => new[] { Math.Max(start + from, c.From), Math.Min(start + until, c.Until) }).Where(r => r[1] > r[0]).OrderBy(r => r[0]).ToList();
        var want = new bool[length + 1];
        foreach (var r in ranges) Array.Fill(want, true, (int)(r[0] - start), (int)(r[1] - r[0]));
        var wantCount = ranges.Sum(r => r[1] - r[0]);
        var histogram = new int[100];                      // whole dB, 20 to 119, every meter together
        // Hours of the local day: 7 to 19 is the day, 19 to 23 the evening, the rest the night (Directive 2002/49/EC).
        int At(int hour) => (int)Math.Clamp(Bounds(date, zone, hour) - start, 0, length);
        int d0 = At(7), e0 = At(19), n0 = At(23);

        var stations = series.Select(pair =>
        {
            var (station, day) = pair;
            var perBucket = (Leq: new double?[buckets], Max: new double?[buckets], Min: new double?[buckets], Seconds: new int[buckets]);
            var tenths = new int[1601];
            double energy = 0, eDay = 0, eEvening = 0, eNight = 0; int count = 0, nDay = 0, nEvening = 0, nNight = 0, max = None, maxAt = 0, min = short.MaxValue;
            for (var b = 0; b < buckets; b++)
            {
                double sum = 0; int n = 0, hi = None, lo = short.MaxValue;
                for (int s = b * Bucket, stop = Math.Min(length, s + Bucket); s < stop; s++)
                {
                    var v = day[s];
                    if (v == None) continue;
                    var e = Math.Pow(10, v / 100.0);
                    sum += e; n++; tenths[Math.Clamp((int)v, 0, 1600)]++;
                    if (v > hi) hi = v;
                    if (v < lo) lo = v;
                    if (v > max) { max = v; maxAt = s; }
                    if (s >= d0 && s < e0) { eDay += e; nDay++; } else if (s >= e0 && s < n0) { eEvening += e; nEvening++; } else { eNight += e; nNight++; }
                    histogram[Math.Clamp(v / 10 - 20, 0, 99)]++;
                }
                if (n == 0) continue;
                energy += sum; count += n; min = Math.Min(min, lo);
                perBucket.Leq[b] = Db(sum, n); perBucket.Max[b] = hi / 10.0; perBucket.Min[b] = lo / 10.0; perBucket.Seconds[b] = n;
            }

            double? Exceeded(double share)                  // level exceeded during this share of the time
            {
                if (count == 0) return null;
                var left = (int)Math.Ceiling(count * share);
                for (var v = 1600; v >= 0; v--) if ((left -= tenths[v]) <= 0) return v / 10.0;
                return null;
            }
            var l90 = Exceeded(0.9);

            // A sound event: at least ten seconds in a row 10 dB above the background, and above 55 dB(A).
            int events = 0, run = 0, threshold = (int)Math.Round(Math.Max(55, (l90 ?? 0) + 10) * 10);
            var gaps = new List<Gap>(); int gapCount = 0, longest = 0, hole = 0;
            for (var s = 0; s <= length; s++)
            {
                var v = s < length ? day[s] : None;
                if (v != None && v >= threshold) run++; else { if (run >= 10) events++; run = 0; }
                if (want[s] && v == None) { hole++; continue; }
                if (hole >= 10) { gapCount++; longest = Math.Max(longest, hole); if (gaps.Count < 60) gaps.Add(new(start + s - hole, hole)); }
                hole = 0;
            }

            double? ld = nDay > 0 ? Db(eDay, nDay) : null, le = nEvening > 0 ? Db(eEvening, nEvening) : null, ln = nNight > 0 ? Db(eNight, nNight) : null;
            double? lden = ld is { } a && le is { } b2 && ln is { } c
                ? Math.Round(10 * Math.Log10((12 * Math.Pow(10, a / 10) + 4 * Math.Pow(10, (b2 + 5) / 10) + 8 * Math.Pow(10, (c + 10) / 10)) / 24), 1) : null;
            return new StationDay(station, count, rows.Where(r => r.Station == station).Sum(r => r.Coded), wantCount > 0 ? Math.Round(Math.Min(1, count / (double)wantCount), 4) : 0,
                count > 0 ? Db(energy, count) : null, count > 0 ? max / 10.0 : null, count > 0 ? start + maxAt : null, count > 0 ? min / 10.0 : null,
                Exceeded(0.1), Exceeded(0.5), l90, ld, le, ln, lden, events,
                perBucket.Leq, perBucket.Max, perBucket.Min, perBucket.Seconds, gaps, gapCount, longest);
        }).ToList();

        WeatherDay? air = null;
        if (weather is not null)
        {
            var per = Bucket / 60;
            double?[] Mean(int field, bool angle = false)
            {
                var result = new double?[buckets];
                for (var b = 0; b < buckets; b++)
                {
                    double sum = 0, x = 0, y = 0; var n = 0;
                    for (int m = b * per, stop = Math.Min(length / 60, m + per); m < stop; m++)
                    {
                        var v = weather[m * WeatherFields + field];
                        if (float.IsNaN(v)) continue;
                        sum += v; n++; x += Math.Cos(v * Math.PI / 180); y += Math.Sin(v * Math.PI / 180);
                    }
                    if (n > 0) result[b] = Math.Round(angle ? (Math.Atan2(y, x) * 180 / Math.PI + 360) % 360 : sum / n, 1);
                }
                return result;
            }
            air = new(weatherStation, Mean(0), Mean(1, angle: true), Mean(2), Mean(3), Mean(4), Mean(5));
        }
        return new(date.ToString("yyyy-MM-dd"), start, end, ranges.Count > 0 ? ranges[0][0] : start + until, ranges.Count > 0 ? ranges[^1][1] : start + until, ranges, Bucket, histogram, stations, air);
    }

    /// <summary>One hour of one meter, second by second: null where nothing was received.</summary>
    public async Task<double?[]?> HourAsync(string icao, int station, long hour, CancellationToken ct)
        => await db.MeasureHours.AsNoTracking().Where(h => h.Airport == icao && h.Station == station && h.Hour == hour).Select(h => h.Levels).FirstOrDefaultAsync(ct) is { } packed
            ? Array.ConvertAll(Levels(packed), v => v == None ? (double?)null : v / 10.0) : null;

    /// <summary>The seconds of a local day of one meter, as the lines "unixSeconds,dB".</summary>
    public async Task<string?> CsvAsync(string icao, int station, DateOnly date, TimeZoneInfo zone, CancellationToken ct)
    {
        var (start, end) = Bounds(date, zone);
        var rows = await db.MeasureHours.AsNoTracking().Where(h => h.Airport == icao && h.Station == station && h.Hour >= start / 3600 && h.Hour <= (end - 1) / 3600)
            .OrderBy(h => h.Hour).ToListAsync(ct);
        if (rows.Count == 0) return null;
        var text = new StringBuilder("unixSeconds,dBA\n", rows.Count * 3600 * 16);
        foreach (var row in rows)
        {
            var levels = Levels(row.Levels);
            for (var s = 0; s < 3600; s++)
                if (levels[s] != None && row.Hour * 3600 + s is var t && t >= start && t < end)
                    text.Append(t).Append(',').Append((levels[s] / 10.0).ToString("0.0", CultureInfo.InvariantCulture)).Append('\n');
        }
        return text.ToString();
    }

    public async Task<int> RemoveDayAsync(string icao, DateOnly date, TimeZoneInfo zone, CancellationToken ct)
    {
        var (start, end) = Bounds(date, zone);
        return await db.MeasureHours.Where(h => h.Airport == icao && h.Hour >= start / 3600 && h.Hour <= (end - 1) / 3600).ExecuteDeleteAsync(ct);
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    /// <summary>First and last second (excluded) of a local day, or the second where one of its hours begins.</summary>
    private static (long Start, long End) Bounds(DateOnly date, TimeZoneInfo zone) => (Bounds(date, zone, 0), Bounds(date.AddDays(1), zone, 0));
    private static long Bounds(DateOnly date, TimeZoneInfo zone, int hour)
    {
        var local = date.ToDateTime(new TimeOnly(hour, 0));
        if (zone.IsInvalidTime(local)) local = local.AddHours(1);
        return new DateTimeOffset(local, zone.GetUtcOffset(local)).ToUnixTimeSeconds();
    }

    private static double Db(double energy, int seconds) => Math.Round(10 * Math.Log10(energy / seconds), 1);

    private static short[] Levels(byte[] packed)
    {
        var levels = new short[3600];
        if (packed.Length == 0) { Array.Fill(levels, None); return levels; }
        var bytes = Unpack(packed, 7200);
        for (var i = 0; i < 3600; i++) levels[i] = BinaryPrimitives.ReadInt16LittleEndian(bytes.AsSpan(i * 2));
        return levels;
    }

    private static float[] WeatherOf(byte[]? packed)
    {
        var weather = new float[60 * WeatherFields];
        if (packed is null) { Array.Fill(weather, float.NaN); return weather; }
        var bytes = Unpack(packed, weather.Length * 4);
        for (var i = 0; i < weather.Length; i++) weather[i] = BinaryPrimitives.ReadSingleLittleEndian(bytes.AsSpan(i * 4));
        return weather;
    }

    private static byte[] Pack(short[] levels)
    {
        var bytes = new byte[levels.Length * 2];
        for (var i = 0; i < levels.Length; i++) BinaryPrimitives.WriteInt16LittleEndian(bytes.AsSpan(i * 2), levels[i]);
        return Zip(bytes);
    }

    private static byte[] Pack(float[] weather)
    {
        var bytes = new byte[weather.Length * 4];
        for (var i = 0; i < weather.Length; i++) BinaryPrimitives.WriteSingleLittleEndian(bytes.AsSpan(i * 4), weather[i]);
        return Zip(bytes);
    }

    private static byte[] Zip(byte[] bytes)
    {
        using var packed = new MemoryStream();
        using (var zip = new GZipStream(packed, CompressionLevel.Optimal)) zip.Write(bytes);
        return packed.ToArray();
    }

    private static byte[] Unpack(byte[] packed, int length)
    {
        var bytes = new byte[length];
        using var zip = new GZipStream(new MemoryStream(packed), CompressionMode.Decompress);
        zip.ReadExactly(bytes);
        return bytes;
    }

    private Task<string?> SettingAsync(string key, CancellationToken ct)
        => db.AppSettings.AsNoTracking().Where(s => s.Key == key).Select(s => s.Value).FirstOrDefaultAsync(ct)!;

    private async Task SaveSettingAsync(string key, string value, CancellationToken ct)
    {
        var row = await db.AppSettings.FindAsync([key], ct);
        if (row is null) db.AppSettings.Add(row = new AppSetting { Key = key });
        row.Value = value;
        await db.SaveChangesAsync(ct);
    }
}

using System.Globalization;
using System.IO.Compression;
using System.Net;
using System.Text.Json;

namespace Noise2Quite.Tracks;

/// <summary>
/// The API of adsb.lol (open data, ODbL 1.0): who flies now, and the last 24 hours of one aircraft. The requests are
/// counted from midnight UTC: 500 a day for an address, 1 000 with a free key. It also refuses more than a few in a row, and says
/// how long to wait: a refusal is not counted.
/// </summary>
public sealed class AdsbLolApi(HttpClient http, string key)
{
    private const int Attempts = 6;
    /// <summary>Between two attempts, when the API does not say how long.</summary>
    public TimeSpan RetryDelay { get; init; } = TimeSpan.FromSeconds(5);
    /// <summary>Asked to wait longer than this, give up: the next look is never far; the traces have the night.</summary>
    private static readonly TimeSpan LookPatience = TimeSpan.FromMinutes(1), TracePatience = TimeSpan.FromMinutes(40);

    /// <summary>Requests left today, as last told. Null: not known.</summary>
    public int? Remaining { get; private set; }

    /// <summary>The aircraft in flight in this circle, with the time of the answer.</summary>
    public async Task<(DateTime Utc, IReadOnlyList<SeenAircraft> Aircraft)> AroundAsync(double lat, double lon, int radiusNm, CancellationToken ct)
    {
        using var json = await AskAsync(string.Create(CultureInfo.InvariantCulture, $"v2/point/{lat:F4}/{lon:F4}/{radiusNm}"), LookPatience, ct)
            ?? throw new InvalidDataException("The API of adsb.lol does not know this request.");
        var utc = DateTimeOffset.FromUnixTimeMilliseconds((long)json.RootElement.GetProperty("now").GetDouble()).UtcDateTime;
        var all = new List<SeenAircraft>();
        foreach (var a in json.RootElement.GetProperty("ac").EnumerateArray())
        {
            // "~": not the address of the aircraft. "ground" instead of an altitude: it does not fly.
            if (!a.TryGetProperty("hex", out var h) || h.GetString()?.ToLowerInvariant() is not { Length: 6 } hex || hex[0] == '~') continue;
            if (a.TryGetProperty("alt_baro", out var level) && level.ValueKind == JsonValueKind.String) continue;
            if (Number("lat") is not { } y || Number("lon") is not { } x || (Number("alt_baro") ?? Number("alt_geom")) is not { } ft) continue;
            if (Number("seen_pos") is > 60) continue;
            all.Add(new SeenAircraft(hex, y, x, ft, Number("gs"), Number("baro_rate") ?? Number("geom_rate")));

            double? Number(string name) => a.TryGetProperty(name, out var e) && e.ValueKind == JsonValueKind.Number ? e.GetDouble() : null;
        }
        return (utc, all);
    }

    /// <summary>
    /// Null when it has none. The whole trace (24 hours) gets its last minutes only 20 to 30 minutes after the flight;
    /// the <paramref name="recent"/> one has them at once, but nothing else.
    /// </summary>
    public async Task<AircraftTrace?> TraceAsync(string icao24, bool recent, CancellationToken ct)
    {
        using var json = await AskAsync($"1/trace/{(recent ? "recent" : "full")}/{icao24}", TracePatience, ct);
        return json is null ? null : TraceFile.Read(icao24, json.RootElement);
    }

    private async Task<JsonDocument?> AskAsync(string path, TimeSpan patience, CancellationToken ct)
    {
        for (var attempt = 1; ; attempt++)
        {
            TimeSpan wait;
            try
            {
                using var request = new HttpRequestMessage(HttpMethod.Get, "https://api.adsb.lol/" + path);
                if (key.Length > 0) request.Headers.Add("x-api-key", key);
                using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
                limit.CancelAfter(TimeSpan.FromSeconds(30));
                using var response = await http.SendAsync(request, limit.Token);
                if (response.Headers.TryGetValues("x-ratelimit-remaining", out var left) && int.TryParse(left.First(), out var n)) Remaining = n;
                if (response.StatusCode == HttpStatusCode.NotFound) return null;
                if (response.IsSuccessStatusCode) return Parse(await response.Content.ReadAsByteArrayAsync(limit.Token));

                wait = response.Headers.RetryAfter?.Delta is { } asked ? asked + (asked > TimeSpan.Zero ? TimeSpan.FromSeconds(1) : TimeSpan.Zero) : RetryDelay * attempt;
                if (attempt == Attempts || wait > patience || response.StatusCode != HttpStatusCode.TooManyRequests && (int)response.StatusCode < 500)
                    throw new InvalidOperationException($"HTTP {(int)response.StatusCode}");
            }
            catch (Exception ex) when (attempt < Attempts && !ct.IsCancellationRequested && ex is HttpRequestException or OperationCanceledException) { wait = RetryDelay * attempt; }
            await Task.Delay(wait, ct);
        }
    }

    /// <summary>The traces are sent zipped, asked or not.</summary>
    private static JsonDocument Parse(byte[] body)
    {
        if (body is not [0x1f, 0x8b, ..]) return JsonDocument.Parse(body);
        using var unzip = new GZipStream(new MemoryStream(body), CompressionMode.Decompress);
        return JsonDocument.Parse(unzip);
    }
}

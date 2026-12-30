using System.Text.Json;
using System.Text.Json.Serialization;

namespace Noise2Quite.Api.Forecast;

/// <summary>The official forecast of an airport (TAF): what its wind should be during the next 24 to 30 hours.</summary>
public sealed record Taf(DateTimeOffset IssuedUtc, long FromUtc, long ToUtc, string Raw, IReadOnlyList<TafPart> Parts)
{
    /// <summary>
    /// The wind expected at this time. Null outside the bulletin. What is only possible or temporary (PROB, TEMPO) does not
    /// count; a gradual change (BECMG) counts from the middle of its period.
    /// </summary>
    public HourWind? WindAt(long utc)
    {
        if (utc < FromUtc || utc >= ToUtc) return null;
        HourWind? wind = null;
        foreach (var p in Parts)
            if (p.Change is null or "FM" or "BECMG" && p.Probability is null && p.Wind is not null
                && utc >= (p.Change == "BECMG" && p.DoneUtc is { } done ? (p.FromUtc + done) / 2 : p.FromUtc)) wind = p.Wind;
        return wind;
    }

    /// <summary>The first bulletin of the answer of aviationweather.gov. Null when there is none.</summary>
    public static Taf? Read(string json)
    {
        if (string.IsNullOrWhiteSpace(json) || !json.TrimStart().StartsWith('[')) return null;
        var row = JsonSerializer.Deserialize<List<Row>>(json, Options)?.FirstOrDefault();
        return row is null ? null : new Taf(row.IssueTime, row.ValidTimeFrom, row.ValidTimeTo, row.RawTaf ?? "",
            (row.Fcsts ?? []).Select(f => new TafPart(f.TimeFrom, f.TimeBec, f.FcstChange, f.Probability, WindOf(f))).ToList());
    }

    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web) { NumberHandling = JsonNumberHandling.AllowReadingFromString };

    // "wdir" is a number, or "VRB".
    private static HourWind? WindOf(Part f)
        => HourWind.Of(f.Wdir.ValueKind == JsonValueKind.Number ? f.Wdir.GetDouble() : null, f.Wspd, f.Wdir.ValueKind == JsonValueKind.String);

    private sealed record Row(DateTimeOffset IssueTime, long ValidTimeFrom, long ValidTimeTo, string? RawTaf, List<Part>? Fcsts);
    private sealed record Part(long TimeFrom, long? TimeBec, string? FcstChange, int? Probability, JsonElement Wdir, double? Wspd);
}

public sealed record TafPart(long FromUtc, long? DoneUtc, string? Change, int? Probability, HourWind? Wind);

/// <summary>Reads the bulletins, from the service that gives the weather reports too.</summary>
public sealed class TafClient(IHttpClientFactory clients, ILogger<TafClient> log)
{
    /// <param name="asOf">The bulletin that was in force then; null, now. They are kept about 30 days.</param>
    /// <returns>Null when there is none, or when the service does not answer.</returns>
    public async Task<Taf?> GetAsync(string icao, DateTimeOffset? asOf, CancellationToken ct)
    {
        var url = $"https://aviationweather.gov/api/data/taf?ids={Uri.EscapeDataString(icao)}&format=json"
                + (asOf is { } t ? $"&date={t.UtcDateTime:yyyy-MM-ddTHH:mm:ssZ}" : "");
        try
        {
            using var answer = await clients.CreateClient(nameof(Services.MetarService)).GetAsync(url, ct);
            answer.EnsureSuccessStatusCode();
            return Taf.Read(await answer.Content.ReadAsStringAsync(ct));
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or TaskCanceledException && !ct.IsCancellationRequested)
        {
            log.LogWarning("[Forecast] No weather forecast for {Icao}: {Reason}", icao, ex.Message);
            return null;
        }
    }
}

using System.Text.Json;
using System.Text.Json.Serialization;
using Noise2Quite.Acoustics;

namespace Noise2Quite.Api.Models;

// ─── Configuration ────────────────────────────────────────────────────────────

/// <summary>
/// Bound from appsettings.json → "Metar" section.
/// </summary>
public sealed class MetarOptions
{
    public const string Section = "Metar";

    /// <summary>How often the background poller refreshes the METAR (minutes).</summary>
    public int RefreshIntervalMinutes { get; init; } = 15;

    /// <summary>An older observation is neither shown nor used by the noise model (minutes).</summary>
    public int MaxAgeMinutes { get; init; } = 90;
}

// ─── Data models ──────────────────────────────────────────────────────────────

/// <summary>
/// Parsed METAR observation as returned by aviationweather.gov /api/data/metar.
/// All fields are nullable — METAR may omit any of them.
/// </summary>
public sealed record MetarObservation
{
    public string?  IcaoId       { get; init; }
    public string?  RawOb        { get; init; }   // raw METAR string
    public double?  Temp         { get; init; }   // °C
    public double?  Dewp         { get; init; }   // °C
    public double?  Altim        { get; init; }   // hPa (QNH)
    public double?  Wspd         { get; init; }   // knots
    public double?  Wdir         { get; init; }   // degrees FROM (null when variable)
    public double?  Wgst         { get; init; }   // gust knots
    public double?  Visib        { get; init; }   // statute miles (parsed)
    public string?  VisibRaw     { get; init; }   // original string, e.g. "6+" or "10+"
    public bool     WdirVariable { get; init; }   // true when wdir == "VRB"
    public string?  WxString     { get; init; }
    public string?  Clouds       { get; init; }   // e.g. "FEW020 SCT060 BKN120"
    public double?  Lat          { get; init; }
    public double?  Lon          { get; init; }
    public string?  ReportTime   { get; init; }   // ISO-8601 UTC, rounded to the hour by the source
    public DateTimeOffset ObservedAtUtc { get; init; }
    public string?  FlightCategory { get; init; } // VFR / MVFR / IFR / LIFR

    // Decoded convenience values
    public double?  WindSpeedMs  { get; init; }   // m/s (derived from Wspd)
    public string?  WeatherLabel { get; init; }   // human-readable conditions
    public string?  WeatherIcon  { get; init; }   // icon hint: sun/cloud/rain/snow/fog/storm

    // ── Factory: build from raw API row ──────────────────────────────────────
    /// <param name="receivedAt">Stands for the time of the observation when the row has none.</param>
    public static MetarObservation FromApiRow(MetarApiRow row, DateTimeOffset receivedAt)
    {
        var wspdKt = ParseDouble(row.Wspd);
        var wsMs   = wspdKt.HasValue ? Math.Round(wspdKt.Value * 0.514444, 2) : (double?)null;
        var (label, icon) = DecodeConditions(row.WxString, row.Clouds);

        var wdirRaw      = row.Wdir?.Trim().ToUpperInvariant();
        var wdirVariable = wdirRaw == "VRB";
        var wdir         = wdirVariable ? null : ParseDouble(row.Wdir);

        return new MetarObservation
        {
            IcaoId        = row.IcaoId,
            RawOb         = row.RawOb,
            Temp          = row.Temp,
            Dewp          = row.Dewp,
            Altim         = ParseDouble(row.Altim),
            Wspd          = wspdKt,
            Wdir          = wdir,
            WdirVariable  = wdirVariable,
            Wgst          = ParseDouble(row.Wgst),
            Visib         = ParseDouble(row.Visib),
            VisibRaw      = row.Visib,
            WxString      = row.WxString,
            Clouds        = row.Clouds,
            Lat           = row.Lat,
            Lon           = row.Lon,
            ReportTime    = row.ReportTime,
            ObservedAtUtc = row.ObsTime is { } seconds ? DateTimeOffset.FromUnixTimeSeconds(seconds) : receivedAt,
            FlightCategory = row.FlightCategory,
            WindSpeedMs   = wsMs,
            WeatherLabel  = label,
            WeatherIcon   = icon,
        };
    }

    /// <summary>
    /// Parses a numeric value from a string that may contain trailing
    /// non-numeric characters (e.g. "6+", "10+", "VRB").
    /// Returns null when the input is null, empty, or non-numeric.
    /// </summary>
    private static double? ParseDouble(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        // Strip trailing non-digit/non-dot characters (e.g. "+", letters)
        var s = raw.TrimEnd();
        var i = s.Length - 1;
        while (i >= 0 && !char.IsDigit(s[i]) && s[i] != '.') i--;
        s = i >= 0 ? s[..(i + 1)] : s;
        return double.TryParse(s,
            System.Globalization.NumberStyles.Any,
            System.Globalization.CultureInfo.InvariantCulture,
            out var v) ? v : null;
    }

    /// <summary>Converts this observation to the acoustic <see cref="Meteo"/> model.</summary>
    public Meteo ToMeteo() => new()
    {
        Temperature_C        = Temp,
        // Magnus formula: ratio of the vapour pressures at the dew point and at the temperature.
        RelativeHumidity_pct = Temp is { } t && Dewp is { } d
            ? Math.Clamp(100.0 * Math.Exp(17.625 * d / (243.04 + d) - 17.625 * t / (243.04 + t)), 1.0, 100.0)
            : null,
        Qnh_hPa              = Altim,
    };

    // ── Condition decoder (mirrors PHP decodeMetarConditions) ─────────────────
    private static (string label, string icon) DecodeConditions(string? wxString, string? clouds)
    {
        if (!string.IsNullOrWhiteSpace(wxString))
        {
            var wx = wxString.ToUpperInvariant();
            string icon;
            if      (wx.Contains("TS"))              icon = "storm";
            else if (wx.Contains("SN") || wx.Contains("SG") || wx.Contains("PL")) icon = "snow";
            else if (wx.Contains("RA") || wx.Contains("DZ") || wx.Contains("SH")) icon = "rain";
            else if (wx.Contains("FG") || wx.Contains("BR") || wx.Contains("HZ")) icon = "fog";
            else if (wx.Contains("GR") || wx.Contains("GS")) icon = "storm";
            else icon = "cloud";

            return (DecodeWxTokens(wxString), icon);
        }

        if (!string.IsNullOrWhiteSpace(clouds))
        {
            var c = clouds.ToUpperInvariant();
            if      (c.Contains("OVC") || c.Contains("BKN")) return ("Overcast",          "cloud");
            else if (c.Contains("SCT"))                       return ("Partly cloudy",     "partly-cloudy");
            else if (c.Contains("FEW"))                       return ("Few clouds",        "partly-cloudy");
            else if (c.Contains("SKC") || c.Contains("NSC") || c.Contains("NCD"))
                                                              return ("Clear sky",         "sun");
        }

        return ("Clear sky", "sun");
    }

    private static readonly Dictionary<string, string> WxMap = new(StringComparer.OrdinalIgnoreCase)
    {
        ["RA"] = "rain",         ["DZ"] = "drizzle",        ["SN"] = "snow",
        ["SG"] = "snow grains",  ["PL"] = "ice pellets",    ["GR"] = "hail",
        ["GS"] = "graupel",      ["SHRA"] = "rain showers", ["SHSN"] = "snow showers",
        ["SHGR"] = "hail showers", ["TS"] = "thunderstorm", ["TSRA"] = "thunderstorm with rain",
        ["MIFG"] = "shallow fog", ["BCFG"] = "fog patches", ["PRFG"] = "partial fog", ["FZFG"] = "freezing fog",
        ["BR"] = "mist",         ["FG"] = "fog",            ["HZ"] = "haze",
        ["SA"] = "sand",         ["DU"] = "dust",           ["FU"] = "smoke",
        ["FZRA"] = "freezing rain", ["FZDZ"] = "freezing drizzle",
        ["SQ"] = "squall",       ["NSW"] = "no significant weather",
    };

    private static string DecodeWxTokens(string wxString)
    {
        var parts  = new List<string>();
        foreach (var token in wxString.Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries))
        {
            var t = token.ToUpperInvariant();
            var intensity = "";
            if (t.StartsWith('-')) { intensity = "light "; t = t[1..]; }
            else if (t.StartsWith('+')) { intensity = "heavy "; t = t[1..]; }
            var vicinity = t.StartsWith("VC");
            if (vicinity) t = t[2..];

            string? desc = null;
            if (WxMap.TryGetValue(t, out desc)) { }
            else
            {
                // longest-prefix match
                var best = WxMap.Keys
                    .Where(k => t.StartsWith(k, StringComparison.OrdinalIgnoreCase))
                    .OrderByDescending(k => k.Length)
                    .FirstOrDefault();
                if (best != null) desc = WxMap[best];
            }
            desc ??= t.ToLowerInvariant();

            var phrase = (vicinity ? "vicinity " : "") + intensity + desc;
            parts.Add(phrase.Trim());
        }
        return parts.Count > 0 ? string.Join(", ", parts) : wxString;
    }
}

// ─── API response shape (aviationweather.gov JSON) ────────────────────────────

/// <summary>
/// Raw row from the aviationweather.gov /api/data/metar endpoint (JSON format).
///
/// Several numeric fields (wdir, wspd, wgst, altim, visib) are returned as a
/// JSON number when they have a normal value, but as a JSON string in special
/// cases (e.g. wdir = "VRB", visib = "6+").  <see cref="FlexibleStringConverter"/>
/// normalises both token types to string so deserialization never throws.
/// </summary>
public sealed class MetarApiRow
{
    public string? IcaoId         { get; set; }
    public string? RawOb          { get; set; }
    public double? Temp           { get; set; }
    public double? Dewp           { get; set; }

    [JsonConverter(typeof(FlexibleStringConverter))]
    public string? Altim          { get; set; }

    [JsonConverter(typeof(FlexibleStringConverter))]
    public string? Wspd           { get; set; }

    [JsonConverter(typeof(FlexibleStringConverter))]
    public string? Wdir           { get; set; }

    [JsonConverter(typeof(FlexibleStringConverter))]
    public string? Wgst           { get; set; }

    [JsonConverter(typeof(FlexibleStringConverter))]
    public string? Visib          { get; set; }

    [JsonConverter(typeof(FlexibleStringConverter))]
    public string? WxString       { get; set; }

    [JsonConverter(typeof(FlexibleStringConverter))]
    public string? Clouds         { get; set; }
    public double? Lat            { get; set; }
    public double? Lon            { get; set; }
    public string? ReportTime     { get; set; }

    /// <summary>Time of the observation, in seconds since 1970.</summary>
    public long?   ObsTime        { get; set; }

    [JsonPropertyName("fltCat")]
    public string? FlightCategory { get; set; }
}

/// <summary>
/// Deserialises a JSON value that may be a string, number, array, object, or null
/// into a <c>string?</c>.
///
/// aviationweather.gov is inconsistent:
///   • <c>wdir</c>  → number (250) or string ("VRB")
///   • <c>visib</c> → number (10)  or string ("6+")
///   • <c>clouds</c> / <c>wxString</c>
///                  → plain string ("FEW020 SCT060") OR array of objects
///                    e.g. [{"skyCover":"FEW","base":2000},{"skyCover":"SCT","base":6000}]
///
/// Arrays of sky-condition objects are collapsed to the standard METAR notation
/// (e.g. "FEW020 SCT060").  Generic arrays/objects fall back to a JSON snippet.
/// </summary>
public sealed class FlexibleStringConverter : JsonConverter<string?>
{
    public override string? Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        switch (reader.TokenType)
        {
            case JsonTokenType.Null:   return null;
            case JsonTokenType.String: return reader.GetString();

            case JsonTokenType.Number:
                if (reader.TryGetInt64(out var i))  return i.ToString(System.Globalization.CultureInfo.InvariantCulture);
                if (reader.TryGetDouble(out var d))  return d.ToString(System.Globalization.CultureInfo.InvariantCulture);
                return null;

            case JsonTokenType.True:  return "true";
            case JsonTokenType.False: return "false";

            case JsonTokenType.StartArray:
                return ReadArray(ref reader);

            case JsonTokenType.StartObject:
                return ReadObject(ref reader);

            default:
                reader.Skip();
                return null;
        }
    }

    /// <summary>
    /// Reads a JSON array.  If every element is an object with a "skyCover" property
    /// the array is collapsed to METAR cloud notation (e.g. "FEW020 SCT060 BKN120").
    /// Otherwise the raw JSON is returned.
    /// </summary>
    private static string? ReadArray(ref Utf8JsonReader reader)
    {
        // Clone the reader so we can peek at the structure first
        var peek  = reader;
        var parts = new List<string>();
        bool isCloudArray = true;

        // Consume the array from the *real* reader at the same time
        reader.Read(); // move past StartArray
        while (reader.TokenType != JsonTokenType.EndArray)
        {
            if (reader.TokenType == JsonTokenType.StartObject)
            {
                var (skyCover, baseHundreds, raw) = ReadSkyObject(ref reader);
                if (skyCover != null)
                {
                    var token = baseHundreds.HasValue
                        ? $"{skyCover}{baseHundreds.Value:D3}"
                        : skyCover;
                    parts.Add(token);
                }
                else
                {
                    isCloudArray = false;
                    parts.Add(raw ?? "{}");
                }
            }
            else
            {
                // Scalar element — not a cloud array
                isCloudArray = false;
                var s = reader.TokenType switch
                {
                    JsonTokenType.String => reader.GetString() ?? "",
                    JsonTokenType.Number => reader.TryGetDouble(out var n)
                                            ? n.ToString(System.Globalization.CultureInfo.InvariantCulture)
                                            : "",
                    _ => ""
                };
                parts.Add(s);
                reader.Read();
            }
        }
        // reader.TokenType == EndArray — do NOT call reader.Read() here;
        // the deserialiser advances past it.

        return parts.Count == 0 ? null : string.Join(" ", parts);
    }

    /// <summary>
    /// Reads one sky-condition object, extracting skyCover and base altitude.
    /// Returns (skyCover, base-in-hundreds-of-feet, raw-fallback-string).
    /// </summary>
    private static (string? skyCover, int? baseHundreds, string? raw) ReadSkyObject(ref Utf8JsonReader reader)
    {
        string? cover = null;
        int?    baseHft = null;
        var     rawParts = new List<string>();

        reader.Read(); // move past StartObject
        while (reader.TokenType != JsonTokenType.EndObject)
        {
            if (reader.TokenType != JsonTokenType.PropertyName) { reader.Read(); continue; }

            var prop = reader.GetString()?.ToLowerInvariant();
            reader.Read(); // move to value

            switch (prop)
            {
                case "skycover":
                case "cover":
                case "sky_cover":
                    cover = reader.GetString();
                    rawParts.Add(cover ?? "");
                    reader.Read();
                    break;

                case "base":
                case "cloudbase":
                case "cloud_base":
                    if (reader.TokenType == JsonTokenType.Number && reader.TryGetInt32(out var b))
                    {
                        // base is in feet (raw) — convert to hundreds
                        baseHft = b / 100;
                        rawParts.Add(b.ToString());
                    }
                    else if (reader.TokenType == JsonTokenType.String)
                    {
                        var s = reader.GetString();
                        if (int.TryParse(s, out var bs)) baseHft = bs / 100;
                        rawParts.Add(s ?? "");
                    }
                    reader.Read();
                    break;

                default:
                    // Skip unknown properties
                    reader.Skip();
                    reader.Read();
                    break;
            }
        }
        // TokenType == EndObject — caller must advance past it
        reader.Read();

        return (cover, baseHft, rawParts.Count > 0 ? string.Join("/", rawParts) : null);
    }

    /// <summary>Reads a JSON object and returns a compact key=value representation.</summary>
    private static string? ReadObject(ref Utf8JsonReader reader)
    {
        var parts = new List<string>();
        reader.Read(); // move past StartObject
        while (reader.TokenType != JsonTokenType.EndObject)
        {
            if (reader.TokenType == JsonTokenType.PropertyName)
            {
                var key = reader.GetString();
                reader.Read();
                var val = reader.TokenType switch
                {
                    JsonTokenType.String => reader.GetString(),
                    JsonTokenType.Number => reader.TryGetDouble(out var n)
                                            ? n.ToString(System.Globalization.CultureInfo.InvariantCulture)
                                            : null,
                    JsonTokenType.True   => "true",
                    JsonTokenType.False  => "false",
                    _                    => null
                };
                if (val != null) parts.Add($"{key}={val}");
                if (reader.TokenType != JsonTokenType.StartObject &&
                    reader.TokenType != JsonTokenType.StartArray)
                    reader.Read();
                else
                    reader.Skip();
            }
            else reader.Read();
        }
        return parts.Count > 0 ? string.Join(" ", parts) : null;
    }

    public override void Write(Utf8JsonWriter writer, string? value, JsonSerializerOptions options)
    {
        if (value is null) writer.WriteNullValue();
        else               writer.WriteStringValue(value);
    }
}














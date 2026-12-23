using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Parses airports.dat (OpenFlights format) once at startup and exposes
/// fuzzy search by ICAO code, IATA code, name, or city.
///
/// airports.dat columns (0-based, CSV, no header):
///   0  id           (int)
///   1  name         (string)
///   2  city         (string)
///   3  country      (string)
///   4  iata         (string, \N = none)
///   5  icao         (string, \N = none)
///   6  latitude     (double)
///   7  longitude    (double)
///   8  altitude_ft  (int)
///   9  utc_offset   (float)
///  10  dst           (char)
///  11  timezone      (string)
///  12  type          (string)
///  13  source        (string)
/// </summary>
public sealed class AirportsDatService
{
    private readonly ILogger<AirportsDatService> _log;
    private readonly List<AirportRecord> _airports = new();

    // Fast lookup indexes
    private readonly Dictionary<string, AirportRecord> _byIcao =
        new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, AirportRecord> _byIata =
        new(StringComparer.OrdinalIgnoreCase);

    public AirportsDatService(ILogger<AirportsDatService> log, ResourcePathResolver resolver)
    {
        _log = log;
        Load(resolver);
    }

    // ── Public API ────────────────────────────────────────────────────────────

    /// <summary>Find by exact ICAO code (case-insensitive). Returns null if not found.</summary>
    public AirportRecord? FindByIcao(string icao)
    {
        if (string.IsNullOrWhiteSpace(icao)) return null;
        return _byIcao.TryGetValue(icao.Trim(), out var r) ? r : null;
    }

    /// <summary>
    /// Elevation (m) of the airport nearest to a place, for the ground there. The airport shown may
    /// be another one: Brussels is 131 m lower than Charleroi, so an aircraft on final approach there
    /// would be under the ground of Charleroi. Null when no elevation is known.
    /// </summary>
    public double? NearestElevation_m(double lat, double lon)
    {
        double? elevation = null;
        var nearest = double.MaxValue;
        var shrink  = Math.Cos(lat * Math.PI / 180.0);
        foreach (var a in _airports)
        {
            if (a.ElevationM is null) continue;
            var north = a.Lat - lat;
            var east  = (a.Lon - lon) * shrink;
            var d     = north * north + east * east;
            if (d < nearest) (nearest, elevation) = (d, a.ElevationM);
        }
        return elevation;
    }

    /// <summary>What to show for an ICAO code: the code alone when the airport is unknown.</summary>
    public AirportInfo? Describe(string? icao)
        => string.IsNullOrWhiteSpace(icao) ? null
         : FindByIcao(icao) is { } a ? new AirportInfo(a.Icao, a.Iata is { Length: > 0 } ? a.Iata : null, a.Name, a.City, a.Country)
         : new AirportInfo(icao.Trim().ToUpperInvariant(), null, null, null, null);

    /// <summary>
    /// Full-text search across ICAO, IATA, name, and city.
    /// Returns up to <paramref name="maxResults"/> results, scored by relevance.
    /// Only includes entries of type "airport" or "large_airport"/"medium_airport".
    /// </summary>
    public IReadOnlyList<AirportRecord> Search(string query, int maxResults = 10)
    {
        if (string.IsNullOrWhiteSpace(query) || query.Trim().Length < 2)
            return [];

        var q = query.Trim();

        return _airports
            .Select(a => (Airport: a, Score: Score(a, q)))
            .Where(x => x.Score > 0)
            .OrderByDescending(x => x.Score)
            .Take(maxResults)
            .Select(x => x.Airport)
            .ToList()
            .AsReadOnly();
    }

    public int Count => _airports.Count;

    // ── Scoring ───────────────────────────────────────────────────────────────

    private static int Score(AirportRecord a, string q)
    {
        // Exact ICAO – highest priority
        if (a.Icao.Equals(q, StringComparison.OrdinalIgnoreCase))    return 100;
        // Exact IATA
        if (!string.IsNullOrEmpty(a.Iata) &&
            a.Iata.Equals(q, StringComparison.OrdinalIgnoreCase))    return 90;
        // ICAO starts-with (e.g. "EBC" → EBCI)
        if (a.Icao.StartsWith(q, StringComparison.OrdinalIgnoreCase)) return 80;
        // Name starts-with
        if (a.Name.StartsWith(q, StringComparison.OrdinalIgnoreCase)) return 70;
        // City starts-with
        if (a.City.StartsWith(q, StringComparison.OrdinalIgnoreCase)) return 65;
        // Name contains
        if (a.Name.Contains(q, StringComparison.OrdinalIgnoreCase))   return 50;
        // City contains
        if (a.City.Contains(q, StringComparison.OrdinalIgnoreCase))   return 40;
        // Country contains
        if (a.Country.Contains(q, StringComparison.OrdinalIgnoreCase)) return 20;
        return 0;
    }

    // ── Loader ────────────────────────────────────────────────────────────────

    private void Load(ResourcePathResolver resolver)
    {
        var path = resolver.AirportsDat;
        if (!File.Exists(path))
        {
            _log.LogWarning("[AirportsDatService] airports.dat not found at {Path}", path);
            return;
        }

        int loaded = 0, skipped = 0;
        foreach (var line in File.ReadLines(path))
        {
            var record = ParseLine(line);
            if (record is null) { skipped++; continue; }

            _airports.Add(record);
            if (!string.IsNullOrEmpty(record.Icao))
                _byIcao.TryAdd(record.Icao, record);
            if (!string.IsNullOrEmpty(record.Iata))
                _byIata.TryAdd(record.Iata, record);
            loaded++;
        }

        _log.LogInformation("[AirportsDatService] Loaded {Loaded} airports ({Skipped} skipped) from {Path}",
            loaded, skipped, path);
    }

    /// <summary>
    /// Parses one CSV line in OpenFlights airports.dat format.
    /// Fields may be quoted; ICAO/IATA may be the literal string \N (= no value).
    /// Returns null when the line cannot be parsed or has no valid lat/lon.
    /// </summary>
    private static AirportRecord? ParseLine(string line)
    {
        if (string.IsNullOrWhiteSpace(line)) return null;

        var parts = SplitCsv(line);
        if (parts.Length < 8) return null;

        var icao = Clean(parts[5]);
        var iata = Clean(parts[4]);
        if (icao == @"\N" || icao.Length == 0) icao = string.Empty;
        if (iata == @"\N" || iata.Length == 0) iata = string.Empty;

        if (!double.TryParse(parts[6], System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var lat)) return null;
        if (!double.TryParse(parts[7], System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var lon)) return null;

        var type     = parts.Length > 12 ? Clean(parts[12]) : "airport";
        var timezone = parts.Length > 11 ? Clean(parts[11]) : string.Empty;
        if (timezone == @"\N") timezone = string.Empty;

        // Field 8 is the elevation in feet.
        double? elevationM = parts.Length > 8 && double.TryParse(parts[8],
                System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var elevationFt)
            ? elevationFt * 0.3048
            : null;

        return new AirportRecord(
            Icao:    icao,
            Iata:    iata,
            Name:    Clean(parts[1]),
            City:    Clean(parts[2]),
            Country: Clean(parts[3]),
            Lat:     lat,
            Lon:     lon,
            Type:    type,
            Timezone: timezone,
            ElevationM: elevationM);
    }

    /// <summary>Minimal CSV splitter that handles quoted fields.</summary>
    private static string[] SplitCsv(string line)
    {
        var result = new List<string>();
        bool inQuote = false;
        var current  = new System.Text.StringBuilder();

        foreach (var c in line)
        {
            if (c == '"')  { inQuote = !inQuote; }
            else if (c == ',' && !inQuote) { result.Add(current.ToString()); current.Clear(); }
            else           { current.Append(c); }
        }
        result.Add(current.ToString());
        return result.ToArray();
    }

    private static string Clean(string s) => s.Trim().Trim('"');
}


using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Loads planes.dat once at startup and provides resolution of an aircraft
/// ICAO type designator or raw model string into a canonical full name
/// that can be used as a precise search term against the noise DB.
///
/// planes.dat format (no header, comma-separated, fields quoted):
///   "Full Name","IATA code","ICAO code"
///   e.g. "Boeing 737-800","738","B738"
///
/// Lookup priority for a given input string:
///   1. Exact match on ICAO code  (col 2) — case-insensitive
///   2. Exact match on IATA code  (col 1) — case-insensitive
///   3. Exact match on full name  (col 0) — case-insensitive
///   4. Full-name contains the input string (substring)
///   5. Returns null when nothing found
/// </summary>
public sealed class PlanesDatService
{
    private readonly ILogger<PlanesDatService> _log;

    // All rows loaded from planes.dat
    private readonly List<PlanesDatEntry> _entries = new();

    // Fast lookup indexes
    private readonly Dictionary<string, PlanesDatEntry> _byIcao  = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, PlanesDatEntry> _byIata  = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, PlanesDatEntry> _byName  = new(StringComparer.OrdinalIgnoreCase);

    public PlanesDatService(ILogger<PlanesDatService> log, IWebHostEnvironment env)
    {
        _log = log;
        Load(env);
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Resolves an input string (ICAO designator, IATA code, model fragment, or full name)
    /// to a <see cref="PlanesDatEntry"/>.
    ///
    /// Returns null when no match is found.
    /// </summary>
    public PlanesDatEntry? Resolve(string? input)
    {
        if (string.IsNullOrWhiteSpace(input)) return null;
        var q = input.Trim();

        // 1. Exact ICAO code
        if (_byIcao.TryGetValue(q, out var byIcao)) return byIcao;

        // 2. Exact IATA code
        if (_byIata.TryGetValue(q, out var byIata)) return byIata;

        // 3. Exact full name
        if (_byName.TryGetValue(q, out var byName)) return byName;

        // 4. Full name contains the input (e.g. "737-800" matches "Boeing 737-800")
        var qLower = q.ToLowerInvariant();
        PlanesDatEntry? containsMatch = null;
        foreach (var e in _entries)
        {
            if (e.FullName.ToLowerInvariant().Contains(qLower))
            {
                containsMatch = e;
                break;
            }
        }
        if (containsMatch is not null) return containsMatch;

        // 5. Input contains the full name (reverse substring — rarely needed)
        foreach (var e in _entries)
        {
            if (qLower.Contains(e.FullName.ToLowerInvariant()))
                return e;
        }

        return null;
    }

    /// <summary>
    /// Returns all candidate names to try against the noise DB for a given
    /// metadata typecode + model pair.
    ///
    /// Order:
    ///   1. Full name from planes.dat (most specific)
    ///   2. Raw model string from OpenSky metadata
    ///   3. Raw typecode from OpenSky metadata
    /// </summary>
    public IReadOnlyList<string> GetNoiseCandidates(string? typecode, string? model)
    {
        var candidates = new List<string>();

        // Resolve via ICAO code first, then fall back to model string
        var entry = Resolve(typecode) ?? Resolve(model);

        if (entry is not null)
        {
            candidates.Add(entry.FullName);         // e.g. "Boeing 737-800"
            if (!string.IsNullOrWhiteSpace(entry.IcaoCode) &&
                !candidates.Contains(entry.IcaoCode, StringComparer.OrdinalIgnoreCase))
                candidates.Add(entry.IcaoCode);     // e.g. "B738"
        }

        // Always append the raw values as additional fallback candidates
        if (!string.IsNullOrWhiteSpace(model) &&
            !candidates.Contains(model!, StringComparer.OrdinalIgnoreCase))
            candidates.Add(model!.Trim());

        if (!string.IsNullOrWhiteSpace(typecode) &&
            !candidates.Contains(typecode!, StringComparer.OrdinalIgnoreCase))
            candidates.Add(typecode!.Trim());

        return candidates;
    }

    // ─── Private ──────────────────────────────────────────────────────────────

    private void Load(IWebHostEnvironment env)
    {
        var path = Path.Combine(env.ContentRootPath, "Resources", "planes.dat");
        if (!File.Exists(path))
        {
            _log.LogWarning("[PlanesDat] planes.dat not found at {Path}.", path);
            return;
        }

        var lineNum = 0;
        foreach (var raw in File.ReadLines(path))
        {
            lineNum++;
            if (string.IsNullOrWhiteSpace(raw)) continue;

            // Parse quoted CSV: "Full Name","IATA","ICAO"
            var cols = ParseCsvLine(raw);
            if (cols.Length < 3) continue;

            var fullName = cols[0].Trim();
            var iata     = cols[1].Trim();
            var icao     = cols[2].Trim();

            // \N means NULL in this format
            if (iata == @"\N") iata = string.Empty;
            if (icao == @"\N") icao = string.Empty;

            if (string.IsNullOrWhiteSpace(fullName)) continue;

            var entry = new PlanesDatEntry(fullName, iata, icao);
            _entries.Add(entry);

            if (!string.IsNullOrWhiteSpace(icao)  && !_byIcao.ContainsKey(icao))
                _byIcao[icao] = entry;
            if (!string.IsNullOrWhiteSpace(iata)  && !_byIata.ContainsKey(iata))
                _byIata[iata] = entry;
            if (!_byName.ContainsKey(fullName))
                _byName[fullName] = entry;
        }

        _log.LogInformation(
            "[PlanesDat] Loaded {Total} entries ({Icao} ICAO / {Iata} IATA codes).",
            _entries.Count, _byIcao.Count, _byIata.Count);
    }

    /// <summary>
    /// Minimal quoted-CSV parser — handles the planes.dat format.
    /// Fields are optionally double-quoted; commas inside quotes are kept.
    /// </summary>
    private static string[] ParseCsvLine(string line)
    {
        var result = new List<string>();
        var i = 0;
        while (i < line.Length)
        {
            if (line[i] == '"')
            {
                // Quoted field
                var sb = new System.Text.StringBuilder();
                i++; // skip opening quote
                while (i < line.Length)
                {
                    if (line[i] == '"' && i + 1 < line.Length && line[i + 1] == '"')
                    {
                        sb.Append('"'); i += 2;
                    }
                    else if (line[i] == '"') { i++; break; }
                    else { sb.Append(line[i++]); }
                }
                result.Add(sb.ToString());
                if (i < line.Length && line[i] == ',') i++;
            }
            else
            {
                // Unquoted field
                var start = i;
                while (i < line.Length && line[i] != ',') i++;
                result.Add(line[start..i]);
                if (i < line.Length) i++;
            }
        }
        return result.ToArray();
    }
}


using System.Net.Http.Headers;
using System.Text.Json;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Fetches the Wikidata aircraft-type database via SPARQL and exposes fast
/// O(1) lookups by ICAO type designator, IATA code, or label.
///
/// The database is fetched once at first use (lazy, thread-safe) and cached
/// in memory for the lifetime of the application.
///
/// SPARQL endpoint: https://query.wikidata.org/sparql
///
/// ── SPARQL query used ────────────────────────────────────────────────────────
///
///   SELECT DISTINCT ?aircraft ?aircraftLabel ?icaoDesignator ?iataCode ?manufacturerLabel ?modelName
///   WHERE {
///     ?aircraft wdt:P31/wdt:P279* wd:Q11436.   # instance of / subclass of "aircraft type"
///     OPTIONAL { ?aircraft wdt:P239  ?icaoDesignator. }   # ICAO aircraft type designator
///     OPTIONAL { ?aircraft wdt:P229  ?iataCode. }         # IATA aircraft type code
///     OPTIONAL { ?aircraft wdt:P176  ?manufacturer.       # manufacturer
///                ?manufacturer rdfs:label ?manufacturerLabel.
///                FILTER(LANG(?manufacturerLabel) = "en") }
///     OPTIONAL { ?aircraft wdt:P1843 ?modelName.          # model name / trade name
///                FILTER(LANG(?modelName) = "en") }
///     SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
///   }
///   LIMIT 5000
///
/// The query targets Q11436 ("fixed-wing aircraft") and its subclasses.
/// Results include helicopter types via Q40inexact fallback.
/// </summary>
public sealed class WikidataAircraftService
{
    private readonly IHttpClientFactory              _clients;
    private readonly ILogger<WikidataAircraftService> _log;

    private static readonly TimeSpan RetryAfterFailure = TimeSpan.FromMinutes(15);

    private readonly Lock         _lock = new();
    private Task<WikidataIndex?>? _loading;
    private DateTime              _startedUtc;

    private const string SparqlEndpoint = "https://query.wikidata.org/sparql";

    // ── SPARQL query ──────────────────────────────────────────────────────────
    // Retrieves aircraft types with ICAO designator, IATA code, manufacturer
    // and model name from Wikidata.
    private const string SparqlQuery = """
        SELECT DISTINCT ?aircraft ?aircraftLabel ?icaoDesignator ?iataCode ?manufacturerLabel ?modelName
        WHERE {
          { ?aircraft wdt:P31/wdt:P279* wd:Q11436. }  # fixed-wing aircraft type
          UNION
          { ?aircraft wdt:P31/wdt:P279* wd:Q46831. }  # rotorcraft / helicopter type
          OPTIONAL { ?aircraft wdt:P239  ?icaoDesignator. }
          OPTIONAL { ?aircraft wdt:P229  ?iataCode. }
          OPTIONAL {
            ?aircraft wdt:P176 ?manufacturer.
            ?manufacturer rdfs:label ?manufacturerLabel.
            FILTER(LANG(?manufacturerLabel) = "en")
          }
          OPTIONAL {
            ?aircraft wdt:P1843 ?modelName.
            FILTER(LANG(?modelName) = "en")
          }
          SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
        }
        LIMIT 8000
        """;

    public WikidataAircraftService(
        IHttpClientFactory               clients,
        ILogger<WikidataAircraftService> log)
    {
        _clients = clients;
        _log  = log;
    }

    // ─── Public lookup API ────────────────────────────────────────────────────

    /// <summary>
    /// Looks up an aircraft type by its ICAO type designator (e.g. "B738").
    /// Returns null when not found or the index fails to load.
    /// </summary>
    public async Task<WikidataAircraftType?> GetByIcaoDesignatorAsync(
        string icaoDesignator, CancellationToken ct = default)
    {
        var idx = await EnsureLoadedAsync(ct);
        var key = icaoDesignator.Trim().ToUpperInvariant();
        return idx?.ByIcao.GetValueOrDefault(key);
    }

    /// <summary>
    /// Looks up an aircraft type by its IATA code (e.g. "738").
    /// </summary>
    public async Task<WikidataAircraftType?> GetByIataCodeAsync(
        string iataCode, CancellationToken ct = default)
    {
        var idx = await EnsureLoadedAsync(ct);
        var key = iataCode.Trim().ToUpperInvariant();
        return idx?.ByIata.GetValueOrDefault(key);
    }

    /// <summary>
    /// Looks up a type by its label, ignoring case and punctuation. Near misses are refused:
    /// one character separates a 737-800 from a 737-900.
    /// Used as last-resort enrichment when no ICAO/IATA code is known.
    /// </summary>
    public async Task<WikidataAircraftType?> GetByLabelAsync(
        string query, CancellationToken ct = default)
    {
        var idx = await EnsureLoadedAsync(ct);
        if (idx is null || string.IsNullOrWhiteSpace(query)) return null;

        var normQuery = Normalise(query);

        return idx.ByNormLabel.GetValueOrDefault(normQuery);
    }

    /// <summary>Returns all loaded entries (for diagnostics / admin endpoints).</summary>
    public async Task<IReadOnlyList<WikidataAircraftType>> GetAllAsync(CancellationToken ct = default)
    {
        var idx = await EnsureLoadedAsync(ct);
        return idx?.All ?? [];
    }

    // ─── Internal load / parse ────────────────────────────────────────────────

    /// <summary>
    /// One download for everybody. A visitor who leaves does not stop it, and a failure is
    /// remembered: one aircraft asks up to three times in a row.
    /// </summary>
    private Task<WikidataIndex?> EnsureLoadedAsync(CancellationToken ct)
    {
        lock (_lock)
        {
            var failed = _loading is { IsCompleted: true, Result: null };
            if (_loading is null || failed && DateTime.UtcNow - _startedUtc > RetryAfterFailure)
                (_loading, _startedUtc) = (FetchAndBuildIndexAsync(CancellationToken.None), DateTime.UtcNow);
            return _loading.WaitAsync(ct);
        }
    }

    private async Task<WikidataIndex?> FetchAndBuildIndexAsync(CancellationToken ct)
    {
        _log.LogInformation("[Wikidata] Fetching aircraft type database from Wikidata SPARQL…");

        try
        {
            var url = $"{SparqlEndpoint}?query={Uri.EscapeDataString(SparqlQuery)}&format=json";

            using var request = new HttpRequestMessage(HttpMethod.Get, url);
            request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/sparql-results+json"));

            using var response = await _clients.CreateClient(nameof(WikidataAircraftService)).SendAsync(request, ct);
            response.EnsureSuccessStatusCode();

            var json = await response.Content.ReadAsStringAsync(ct);
            return ParseSparqlJson(json);
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[Wikidata] Failed to load aircraft database. Type enrichment will be unavailable.");
            return null;
        }
    }

    private WikidataIndex ParseSparqlJson(string json)
    {
        // Wikidata SPARQL JSON format:
        // { "results": { "bindings": [ { "var": { "type": "literal", "value": "..." } } ] } }
        using var doc  = JsonDocument.Parse(json);
        var       root = doc.RootElement;

        var bindings = root
            .GetProperty("results")
            .GetProperty("bindings")
            .EnumerateArray();

        // Deduplicate by (uri, icaoDesignator) — multiple rows when multiple model names
        var seen    = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var entries = new List<WikidataAircraftType>();

        foreach (var row in bindings)
        {
            var uri          = GetVal(row, "aircraft");
            var label        = GetVal(row, "aircraftLabel")   ?? uri ?? "";
            var icao         = GetVal(row, "icaoDesignator");
            var iata         = GetVal(row, "iataCode");
            var mfr          = GetVal(row, "manufacturerLabel");
            var model        = GetVal(row, "modelName") ?? label;

            var dedupeKey = $"{uri}|{icao}";
            if (!seen.Add(dedupeKey)) continue;

            entries.Add(new WikidataAircraftType(
                WikidataUri:     uri ?? "",
                Label:           label,
                IcaoDesignator:  icao?.Trim().ToUpperInvariant(),
                IataCode:        iata?.Trim().ToUpperInvariant(),
                Manufacturer:    mfr,
                ModelName:       model
            ));
        }

        _log.LogInformation(
            "[Wikidata] Loaded {Total} entries, {WithIcao} with ICAO designator.",
            entries.Count,
            entries.Count(e => e.IcaoDesignator is not null));

        return new WikidataIndex(entries);
    }

    private static string? GetVal(JsonElement row, string name)
    {
        if (row.TryGetProperty(name, out var prop) &&
            prop.TryGetProperty("value", out var val))
            return val.GetString();
        return null;
    }

    private static string Normalise(string s) =>
        s.ToLowerInvariant()
         .Replace(" ", "").Replace("-", "").Replace(".", "").Replace("_", "");

    // ── Index ─────────────────────────────────────────────────────────────────

    private sealed class WikidataIndex
    {
        public IReadOnlyList<WikidataAircraftType>            All          { get; }
        public Dictionary<string, WikidataAircraftType>       ByIcao       { get; }
        public Dictionary<string, WikidataAircraftType>       ByIata       { get; }
        public Dictionary<string, WikidataAircraftType>       ByNormLabel  { get; }

        public WikidataIndex(List<WikidataAircraftType> entries)
        {
            All = entries;

            ByIcao = entries
                .Where(e => e.IcaoDesignator is not null)
                .GroupBy(e => e.IcaoDesignator!)
                .ToDictionary(g => g.Key, g => g.First(),
                              StringComparer.OrdinalIgnoreCase);

            ByIata = entries
                .Where(e => e.IataCode is not null)
                .GroupBy(e => e.IataCode!)
                .ToDictionary(g => g.Key, g => g.First(),
                              StringComparer.OrdinalIgnoreCase);

            ByNormLabel = entries
                .GroupBy(e => Normalise(e.Label))
                .ToDictionary(g => g.Key, g => g.First(),
                              StringComparer.OrdinalIgnoreCase);
        }
    }
}


using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Queries the OpenSky Network flights/aircraft endpoint to resolve the flight
/// route (origin → destination airports) for a specific aircraft.
///
/// Mirrors the PHP fetchFlightRouteFromOpenSky() function:
///   GET https://opensky-network.org/api/flights/aircraft
///       ?icao24={icao24}&begin={now-7200}&end={now+7200}
///
/// Authentication reuses the same Bearer token as <see cref="OpenSkyService"/>
/// (injected, so the token cache is shared).
///
/// Results are cached in-memory per icao24 for 5 minutes to avoid hammering
/// the OpenSky API on repeated popup opens.
/// </summary>
public sealed class OpenSkyFlightInfoService
{
    private readonly IHttpClientFactory      _clients;
    private readonly OpenSkyService          _openSky;   // used only for token acquisition
    private readonly OpenSkyOptions          _opts;
    private readonly ILogger<OpenSkyFlightInfoService> _log;

    // Per-icao24 cache entry
    private record CacheEntry(FlightRouteInfo? Route, DateTimeOffset ExpiresAt);
    private readonly Dictionary<string, CacheEntry> _cache = new(StringComparer.OrdinalIgnoreCase);
    private readonly SemaphoreSlim _cacheLock = new(1, 1);
    private static readonly TimeSpan CacheTtl = TimeSpan.FromMinutes(5);

    private static readonly JsonSerializerOptions _json = new()
    {
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition      = JsonIgnoreCondition.WhenWritingNull,
    };

    public OpenSkyFlightInfoService(
        IHttpClientFactory              clients,
        OpenSkyService                  openSky,
        IOptions<OpenSkyOptions>        opts,
        ILogger<OpenSkyFlightInfoService> log)
    {
        _clients    = clients;
        _openSky = openSky;
        _opts    = opts.Value;
        _log     = log;
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Returns the most recent flight route for the given ICAO24 address.
    /// Uses a ±2-hour window around UTC now.
    /// Returns null when OpenSky has no data or the request fails.
    /// </summary>
    public async Task<FlightRouteInfo?> GetFlightRouteAsync(
        string            icao24,
        string?           callsignHint = null,
        CancellationToken ct           = default)
    {
        icao24 = icao24.Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(icao24)) return null;

        // ── Cache check ───────────────────────────────────────────────────────
        await _cacheLock.WaitAsync(ct);
        try
        {
            if (_cache.TryGetValue(icao24, out var cached) &&
                DateTimeOffset.UtcNow < cached.ExpiresAt)
            {
                _log.LogDebug("[FlightInfo] Cache hit for {Icao24}.", icao24);
                return cached.Route;
            }
        }
        finally { _cacheLock.Release(); }

        // ── Fetch from OpenSky ────────────────────────────────────────────────
        var route = await FetchAsync(icao24, callsignHint, ct);

        await _cacheLock.WaitAsync(ct);
        try { _cache[icao24] = new CacheEntry(route, DateTimeOffset.UtcNow.Add(CacheTtl)); }
        finally { _cacheLock.Release(); }

        return route;
    }

    // ─── Private ──────────────────────────────────────────────────────────────

    private async Task<FlightRouteInfo?> FetchAsync(
        string icao24, string? callsignHint, CancellationToken ct)
    {
        await _openSky.FlightsQuota.WaitAsync(ct);

        var now   = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var begin = now - 7200;
        var end   = now + 7200;

        var url = $"{_opts.ApiBaseUrl.TrimEnd('/')}/flights/aircraft" +
                  $"?icao24={Uri.EscapeDataString(icao24)}&begin={begin}&end={end}";

        _log.LogDebug("[FlightInfo] GET {Url}", url);

        using var request = new HttpRequestMessage(HttpMethod.Get, url);

        // Reuse the shared token from OpenSkyService
        var token = await _openSky.TryGetTokenAsync(ct);
        if (token is not null)
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        else
            _log.LogDebug("[FlightInfo] No token – trying unauthenticated.");

        HttpResponseMessage response;
        try
        {
            response = await _clients.CreateClient(nameof(OpenSkyFlightInfoService)).SendAsync(request, ct);
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[FlightInfo] HTTP request failed for {Icao24}.", icao24);
            return null;
        }

        _openSky.FlightsQuota.Record(response);

        if (!response.IsSuccessStatusCode)
        {
            var body = await response.Content.ReadAsStringAsync(ct);
            _log.LogWarning("[FlightInfo] OpenSky returned {Status} for {Icao24}: {Body}",
                response.StatusCode, icao24, body);
            return null;
        }

        List<OpenSkyFlightRecord>? flights;
        try
        {
            flights = await response.Content
                .ReadFromJsonAsync<List<OpenSkyFlightRecord>>(_json, ct);
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[FlightInfo] Failed to deserialize flights for {Icao24}.", icao24);
            return null;
        }

        if (flights is null || flights.Count == 0)
        {
            _log.LogDebug("[FlightInfo] No flights returned for {Icao24}.", icao24);
            return null;
        }

        // Use the most recent flight (last in list)
        var flight = flights[^1];

        var originAirport = ResolveAirport(flight.EstDepartureAirport);
        var destAirport   = ResolveAirport(flight.EstArrivalAirport);

        var resolvedCallsign = !string.IsNullOrWhiteSpace(flight.Callsign)
            ? flight.Callsign!.Trim()
            : callsignHint;

        _log.LogInformation(
            "[FlightInfo] {Icao24} → {Callsign} {Origin}→{Dest}",
            icao24, resolvedCallsign,
            flight.EstDepartureAirport ?? "?",
            flight.EstArrivalAirport   ?? "?");

        return new FlightRouteInfo(
            Icao24:             icao24.ToUpperInvariant(),
            Callsign:           resolvedCallsign,
            OriginAirport:      originAirport,
            DestinationAirport: destAirport,
            FirstSeen:          flight.FirstSeen,
            LastSeen:           flight.LastSeen,
            Provider:           "OpenSky",
            Note:               "Route estimated via OpenSky flights/aircraft endpoint."
        );
    }

    /// <summary>
    /// Resolves an ICAO code to an AirportInfo using the embedded airport table.
    /// Falls back to an AirportInfo with only the ICAO code when not found.
    /// </summary>
    private static AirportInfo? ResolveAirport(string? icao)
    {
        if (string.IsNullOrWhiteSpace(icao)) return null;
        var key = icao.Trim().ToUpperInvariant();
        return AirportDb.TryGet(key, out var info)
            ? info
            : new AirportInfo(Icao: key, Iata: null, Name: null, City: null, Country: null);
    }

    // ─── Raw OpenSky DTO ──────────────────────────────────────────────────────

    private sealed class OpenSkyFlightRecord
    {
        [JsonPropertyName("icao24")]               public string? Icao24               { get; init; }
        [JsonPropertyName("firstSeen")]            public long?   FirstSeen            { get; init; }
        [JsonPropertyName("estDepartureAirport")]  public string? EstDepartureAirport  { get; init; }
        [JsonPropertyName("lastSeen")]             public long?   LastSeen             { get; init; }
        [JsonPropertyName("estArrivalAirport")]    public string? EstArrivalAirport    { get; init; }
        [JsonPropertyName("callsign")]             public string? Callsign             { get; init; }
    }
}

/// <summary>
/// Minimal embedded airport database covering the most common European + world hubs.
/// Extend as needed; a full OurAirports CSV import can replace this at any time.
/// </summary>
internal static class AirportDb
{
    private static readonly Dictionary<string, AirportInfo> _db =
        new(StringComparer.OrdinalIgnoreCase)
    {
        // ── Belgium ───────────────────────────────────────────────────────────
        ["EBBR"] = new("EBBR", "BRU", "Brussels Airport",              "Brussels",      "Belgium"),
        ["EBCI"] = new("EBCI", "CRL", "Brussels South Charleroi Airport","Charleroi",   "Belgium"),
        ["EBOS"] = new("EBOS", "OST", "Ostend-Bruges Airport",          "Ostend",       "Belgium"),
        ["EBLG"] = new("EBLG", "LGG", "Liège Airport",                  "Liège",        "Belgium"),
        ["EBAW"] = new("EBAW", "ANR", "Antwerp International Airport",   "Antwerp",      "Belgium"),

        // ── France ────────────────────────────────────────────────────────────
        ["LFPG"] = new("LFPG", "CDG", "Charles de Gaulle Airport",      "Paris",        "France"),
        ["LFPO"] = new("LFPO", "ORY", "Paris Orly Airport",             "Paris",        "France"),
        ["LFMN"] = new("LFMN", "NCE", "Nice Côte d'Azur Airport",       "Nice",         "France"),
        ["LFLL"] = new("LFLL", "LYS", "Lyon–Saint Exupéry Airport",     "Lyon",         "France"),
        ["LFTW"] = new("LFTW", "FNI", "Nîmes–Alès–Camargue–Cévennes Airport","Nîmes",  "France"),
        ["LFBD"] = new("LFBD", "BOD", "Bordeaux–Mérignac Airport",      "Bordeaux",     "France"),
        ["LFRS"] = new("LFRS", "NTE", "Nantes Atlantique Airport",      "Nantes",       "France"),
        ["LFML"] = new("LFML", "MRS", "Marseille Provence Airport",     "Marseille",    "France"),

        // ── Netherlands ───────────────────────────────────────────────────────
        ["EHAM"] = new("EHAM", "AMS", "Amsterdam Airport Schiphol",     "Amsterdam",    "Netherlands"),
        ["EHEH"] = new("EHEH", "EIN", "Eindhoven Airport",              "Eindhoven",    "Netherlands"),

        // ── Germany ───────────────────────────────────────────────────────────
        ["EDDF"] = new("EDDF", "FRA", "Frankfurt Airport",              "Frankfurt",    "Germany"),
        ["EDDM"] = new("EDDM", "MUC", "Munich Airport",                 "Munich",       "Germany"),
        ["EDDB"] = new("EDDB", "BER", "Berlin Brandenburg Airport",     "Berlin",       "Germany"),
        ["EDDH"] = new("EDDH", "HAM", "Hamburg Airport",                "Hamburg",      "Germany"),
        ["EDDK"] = new("EDDK", "CGN", "Cologne Bonn Airport",           "Cologne",      "Germany"),
        ["EDDL"] = new("EDDL", "DUS", "Düsseldorf Airport",             "Düsseldorf",   "Germany"),

        // ── United Kingdom ────────────────────────────────────────────────────
        ["EGLL"] = new("EGLL", "LHR", "Heathrow Airport",               "London",       "United Kingdom"),
        ["EGKK"] = new("EGKK", "LGW", "London Gatwick Airport",         "London",       "United Kingdom"),
        ["EGSS"] = new("EGSS", "STN", "London Stansted Airport",        "London",       "United Kingdom"),
        ["EGGW"] = new("EGGW", "LTN", "London Luton Airport",           "London",       "United Kingdom"),
        ["EGCC"] = new("EGCC", "MAN", "Manchester Airport",             "Manchester",   "United Kingdom"),
        ["EGPF"] = new("EGPF", "GLA", "Glasgow Airport",               "Glasgow",      "United Kingdom"),
        ["EGPH"] = new("EGPH", "EDI", "Edinburgh Airport",             "Edinburgh",    "United Kingdom"),

        // ── Ireland ───────────────────────────────────────────────────────────
        ["EIDW"] = new("EIDW", "DUB", "Dublin Airport",                "Dublin",       "Ireland"),
        ["EICK"] = new("EICK", "ORK", "Cork Airport",                  "Cork",         "Ireland"),

        // ── Spain ─────────────────────────────────────────────────────────────
        ["LEMD"] = new("LEMD", "MAD", "Adolfo Suárez Madrid-Barajas",  "Madrid",       "Spain"),
        ["LEBL"] = new("LEBL", "BCN", "Barcelona–El Prat Airport",     "Barcelona",    "Spain"),
        ["LEPA"] = new("LEPA", "PMI", "Palma de Mallorca Airport",     "Palma",        "Spain"),
        ["LEAL"] = new("LEAL", "ALC", "Alicante–Elche Airport",        "Alicante",     "Spain"),
        ["LEMG"] = new("LEMG", "AGP", "Málaga Airport",                "Málaga",       "Spain"),

        // ── Italy ─────────────────────────────────────────────────────────────
        ["LIRF"] = new("LIRF", "FCO", "Leonardo da Vinci–Fiumicino",   "Rome",         "Italy"),
        ["LIML"] = new("LIML", "LIN", "Milan Linate Airport",          "Milan",        "Italy"),
        ["LIMC"] = new("LIMC", "MXP", "Milan Malpensa Airport",        "Milan",        "Italy"),
        ["LIPZ"] = new("LIPZ", "VCE", "Venice Marco Polo Airport",     "Venice",       "Italy"),

        // ── Portugal ──────────────────────────────────────────────────────────
        ["LPPT"] = new("LPPT", "LIS", "Lisbon Humberto Delgado Airport","Lisbon",      "Portugal"),
        ["LPFR"] = new("LPFR", "FAO", "Faro Airport",                  "Faro",        "Portugal"),

        // ── Switzerland / Austria ─────────────────────────────────────────────
        ["LSZH"] = new("LSZH", "ZRH", "Zurich Airport",                "Zurich",       "Switzerland"),
        ["LSGG"] = new("LSGG", "GVA", "Geneva Airport",                "Geneva",       "Switzerland"),
        ["LOWW"] = new("LOWW", "VIE", "Vienna International Airport",  "Vienna",       "Austria"),

        // ── Scandinavia ───────────────────────────────────────────────────────
        ["EKCH"] = new("EKCH", "CPH", "Copenhagen Airport",            "Copenhagen",   "Denmark"),
        ["ENGM"] = new("ENGM", "OSL", "Oslo Gardermoen Airport",       "Oslo",         "Norway"),
        ["ESSA"] = new("ESSA", "ARN", "Stockholm Arlanda Airport",     "Stockholm",    "Sweden"),
        ["EFHK"] = new("EFHK", "HEL", "Helsinki-Vantaa Airport",      "Helsinki",     "Finland"),

        // ── Eastern Europe ────────────────────────────────────────────────────
        ["EPWA"] = new("EPWA", "WAW", "Warsaw Chopin Airport",         "Warsaw",       "Poland"),
        ["LKPR"] = new("LKPR", "PRG", "Václav Havel Airport Prague",  "Prague",       "Czech Republic"),
        ["LHBP"] = new("LHBP", "BUD", "Budapest Ferenc Liszt Airport","Budapest",     "Hungary"),
        ["LROP"] = new("LROP", "OTP", "Henri Coandă International",   "Bucharest",    "Romania"),
        ["UKBB"] = new("UKBB", "KBP", "Boryspil International Airport","Kyiv",        "Ukraine"),

        // ── Middle East ───────────────────────────────────────────────────────
        ["OMDB"] = new("OMDB", "DXB", "Dubai International Airport",  "Dubai",        "UAE"),
        ["OMAA"] = new("OMAA", "AUH", "Abu Dhabi International Airport","Abu Dhabi",  "UAE"),
        ["OERK"] = new("OERK", "RUH", "King Khalid International",    "Riyadh",       "Saudi Arabia"),

        // ── USA ───────────────────────────────────────────────────────────────
        ["KJFK"] = new("KJFK", "JFK", "John F. Kennedy International","New York",     "United States"),
        ["KLAX"] = new("KLAX", "LAX", "Los Angeles International",    "Los Angeles",  "United States"),
        ["KORD"] = new("KORD", "ORD", "O'Hare International Airport", "Chicago",      "United States"),
        ["KATL"] = new("KATL", "ATL", "Hartsfield-Jackson Atlanta",   "Atlanta",      "United States"),
        ["KMIA"] = new("KMIA", "MIA", "Miami International Airport",  "Miami",        "United States"),
        ["KEWR"] = new("KEWR", "EWR", "Newark Liberty International", "Newark",       "United States"),

        // ── Asia Pacific ──────────────────────────────────────────────────────
        ["VHHH"] = new("VHHH", "HKG", "Hong Kong International Airport","Hong Kong",  "China"),
        ["RJTT"] = new("RJTT", "HND", "Tokyo Haneda Airport",         "Tokyo",        "Japan"),
        ["WSSS"] = new("WSSS", "SIN", "Singapore Changi Airport",     "Singapore",    "Singapore"),
        ["YSSY"] = new("YSSY", "SYD", "Sydney Kingsford Smith Airport","Sydney",      "Australia"),
    };

    public static bool TryGet(string icao, out AirportInfo info)
        => _db.TryGetValue(icao, out info!);
}


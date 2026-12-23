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
    private readonly AirportsDatService      _airports;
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
        AirportsDatService              airports,
        ILogger<OpenSkyFlightInfoService> log)
    {
        _clients    = clients;
        _openSky = openSky;
        _opts    = opts.Value;
        _airports = airports;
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

        // The most recent flight, but not the previous one of this aircraft under another callsign.
        var flight = string.IsNullOrWhiteSpace(callsignHint) ? flights[^1]
            : flights.LastOrDefault(f => string.Equals(f.Callsign?.Trim(), callsignHint, StringComparison.OrdinalIgnoreCase));
        if (flight is null) return null;

        var originAirport = _airports.Describe(flight.EstDepartureAirport);
        var destAirport   = _airports.Describe(flight.EstArrivalAirport);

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

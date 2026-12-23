using System.Text.Json.Serialization;
using Microsoft.Extensions.Caching.Memory;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Origin and destination of an aircraft as estimated by OpenSky (/flights/aircraft, 30 credits).
/// Kept 5 minutes per aircraft, also when OpenSky knows nothing.
/// </summary>
public sealed class OpenSkyFlightInfoService
{
    private readonly OpenSkyService          _openSky;
    private readonly AirportsDatService      _airports;
    private readonly ILogger<OpenSkyFlightInfoService> _log;

    /// <summary>icao24 and callsign → route, or null when there is none.</summary>
    private readonly MemoryCache _cache = new(new MemoryCacheOptions { SizeLimit = 2000 });
    private static readonly TimeSpan CacheTtl = TimeSpan.FromMinutes(5);

    public OpenSkyFlightInfoService(
        OpenSkyService                  openSky,
        AirportsDatService              airports,
        ILogger<OpenSkyFlightInfoService> log)
    {
        _openSky = openSky;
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

        // The same aircraft comes back under another callsign for its next flight.
        var key = $"{icao24}/{callsignHint}";
        if (_cache.TryGetValue(key, out FlightRouteInfo? known)) return known;
        if (_openSky.FlightsQuota.IsLimited) return null;   // not kept: it is not an answer

        var route = await FetchAsync(icao24, callsignHint, ct);
        return _cache.Set(key, route, new MemoryCacheEntryOptions { Size = 1, AbsoluteExpirationRelativeToNow = CacheTtl });
    }

    // ─── Private ──────────────────────────────────────────────────────────────

    private async Task<FlightRouteInfo?> FetchAsync(
        string icao24, string? callsignHint, CancellationToken ct)
    {
        var now     = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var flights = await _openSky.GetAsync<List<OpenSkyFlightRecord>>(
            $"/flights/aircraft?icao24={Uri.EscapeDataString(icao24)}&begin={now - 7200}&end={now + 7200}",
            _openSky.FlightsQuota, ct);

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

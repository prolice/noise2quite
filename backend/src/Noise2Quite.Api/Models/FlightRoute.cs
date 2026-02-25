namespace Noise2Quite.Api.Models;

/// <summary>Basic airport information resolved from an ICAO code.</summary>
public sealed record AirportInfo(
    /// <summary>ICAO 4-letter airport code (e.g. "EBBR").</summary>
    string  Icao,
    /// <summary>IATA 3-letter code (e.g. "BRU"). Null when unknown.</summary>
    string? Iata,
    /// <summary>Human-readable airport name (e.g. "Brussels Airport").</summary>
    string? Name,
    /// <summary>City served (e.g. "Brussels").</summary>
    string? City,
    /// <summary>Country name (e.g. "Belgium").</summary>
    string? Country
);

/// <summary>
/// Flight route information for one aircraft resolved from the
/// OpenSky flights/aircraft endpoint.
/// Mirrors the PHP fetchFlightRouteFromOpenSky result shape.
/// </summary>
public sealed record FlightRouteInfo(
    /// <summary>ICAO24 hex address queried.</summary>
    string       Icao24,

    /// <summary>Callsign found in the flight record (may differ from live state).</summary>
    string?      Callsign,

    /// <summary>Origin airport (null when OpenSky could not determine it).</summary>
    AirportInfo? OriginAirport,

    /// <summary>Destination airport (null when OpenSky could not determine it).</summary>
    AirportInfo? DestinationAirport,

    /// <summary>Unix timestamp when the flight was first seen.</summary>
    long?        FirstSeen,

    /// <summary>Unix timestamp when the flight was last seen.</summary>
    long?        LastSeen,

    /// <summary>Data provider label.</summary>
    string       Provider,

    /// <summary>Free-text note (e.g. "Estimated route via OpenSky fallback").</summary>
    string?      Note
);


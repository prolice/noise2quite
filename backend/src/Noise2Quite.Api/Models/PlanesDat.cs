namespace Noise2Quite.Api.Models;

/// <summary>
/// One entry from planes.dat.
/// Fields: full aircraft name, IATA type code, ICAO type designator.
/// </summary>
public sealed record PlanesDatEntry(
    /// <summary>Canonical full name (e.g. "Boeing 737-800").</summary>
    string FullName,
    /// <summary>IATA type code (e.g. "738"). Empty string when not available.</summary>
    string IataCode,
    /// <summary>ICAO type designator (e.g. "B738"). Empty string when not available.</summary>
    string IcaoCode
);


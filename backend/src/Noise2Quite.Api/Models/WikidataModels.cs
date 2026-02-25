namespace Noise2Quite.Api.Models;

/// <summary>One aircraft type entry resolved from Wikidata SPARQL.</summary>
public sealed record WikidataAircraftType(
    /// <summary>Wikidata entity URI (e.g. "http://www.wikidata.org/entity/Q334").</summary>
    string  WikidataUri,
    /// <summary>Human-readable label (e.g. "Boeing 737-800").</summary>
    string  Label,
    /// <summary>ICAO type designator (e.g. "B738"). Null when not available.</summary>
    string? IcaoDesignator,
    /// <summary>IATA type code (e.g. "738"). Null when not available.</summary>
    string? IataCode,
    /// <summary>Manufacturer name (e.g. "Boeing"). Null when not available.</summary>
    string? Manufacturer,
    /// <summary>Short model name suitable for noise-DB lookup (e.g. "737-800").</summary>
    string? ModelName
);

/// <summary>
/// Enriched aircraft type information returned by GET /api/aircraft/{icao24}/enrich.
/// Combines Wikidata metadata with the noise certification lookup.
/// </summary>
public sealed record AircraftTypeResponse(
    /// <summary>ICAO 24-bit hex address queried.</summary>
    string                Icao24,
    /// <summary>Aircraft type resolved from Wikidata (null when unknown).</summary>
    WikidataAircraftType? WikidataType,
    /// <summary>Best noise certification data found (null when not matched).</summary>
    NoiseDataResponse?    NoiseData,
    /// <summary>The exact string submitted to the noise DB.</summary>
    string?               NoiseQueryString,
    /// <summary>
    /// Which resolution step succeeded:
    ///   "wikidata-icao" | "wikidata-iata" | "wikidata-label" |
    ///   "wikidata-callsign-icao" | "wikidata-callsign-label" |
    ///   "noise-direct" | "noise-callsign" | "none"
    /// </summary>
    string                TypeSource,
    /// <summary>Ordered list of hints attempted (for diagnostics).</summary>
    IReadOnlyList<string> HintsTried,
    /// <summary>
    /// Flight route resolved from OpenSky flights/aircraft endpoint.
    /// Null when the endpoint returned no data or the call failed.
    /// </summary>
    FlightRouteInfo?           FlightRoute,
    /// <summary>
    /// Aircraft metadata from OpenSky /api/metadata/aircraft/icao/{icao24}.
    /// Contains typecode, model, operator, registration, manufacturer.
    /// Null when not found or unavailable.
    /// </summary>
    OpenSkyAircraftMetadata?   Metadata
);

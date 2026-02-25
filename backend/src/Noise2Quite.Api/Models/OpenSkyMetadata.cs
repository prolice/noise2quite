using System.Text.Json.Serialization;

namespace Noise2Quite.Api.Models;

/// <summary>
/// Mirrors the OpenSky Network metadata endpoint response:
///   GET https://opensky-network.org/api/metadata/aircraft/icao/{icao24}
///
/// All fields are nullable – the endpoint returns partial data frequently.
/// </summary>
public sealed record OpenSkyAircraftMetadata(
    /// <summary>ICAO 24-bit hex address (e.g. "4D21F0").</summary>
    [property: JsonPropertyName("icao24")]
    string? Icao24,

    /// <summary>Aircraft registration / tail number (e.g. "EI-DLJ").</summary>
    [property: JsonPropertyName("registration")]
    string? Registration,

    /// <summary>Manufacturer name (e.g. "BOEING").</summary>
    [property: JsonPropertyName("manufacturerName")]
    string? ManufacturerName,

    /// <summary>Manufacturer ICAO code (e.g. "BOEING").</summary>
    [property: JsonPropertyName("manufacturerIcao")]
    string? ManufacturerIcao,

    /// <summary>Full model name (e.g. "737-8AS").</summary>
    [property: JsonPropertyName("model")]
    string? Model,

    /// <summary>
    /// ICAO aircraft type designator (e.g. "B738").
    /// This is the most reliable type identifier — use as priority typeHint.
    /// </summary>
    [property: JsonPropertyName("typecode")]
    string? Typecode,

    /// <summary>Serial number / construction number.</summary>
    [property: JsonPropertyName("serialNumber")]
    string? SerialNumber,

    /// <summary>Line number in the manufacturer's production sequence.</summary>
    [property: JsonPropertyName("lineNumber")]
    string? LineNumber,

    /// <summary>ICAO aircraft class (e.g. "L2J" = land, 2 jet engines).</summary>
    [property: JsonPropertyName("icaoAircraftClass")]
    string? IcaoAircraftClass,

    /// <summary>Operator / airline name (e.g. "Ryanair").</summary>
    [property: JsonPropertyName("operator")]
    string? Operator,

    /// <summary>Operator ICAO code (e.g. "RYR").</summary>
    [property: JsonPropertyName("operatorIcao")]
    string? OperatorIcao,

    /// <summary>Operator IATA code (e.g. "FR").</summary>
    [property: JsonPropertyName("operatorIata")]
    string? OperatorIata,

    /// <summary>Operator call sign (e.g. "RYANAIR").</summary>
    [property: JsonPropertyName("operatorCallsign")]
    string? OperatorCallsign,

    /// <summary>Country of registration (e.g. "Ireland").</summary>
    [property: JsonPropertyName("country")]
    string? Country,

    /// <summary>Category description (e.g. "No ADS-B Emitter Category Information").</summary>
    [property: JsonPropertyName("categoryDescription")]
    string? CategoryDescription
);


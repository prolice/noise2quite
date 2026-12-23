namespace Noise2Quite.Api.Models;

/// <summary>What is known about one aircraft, returned by GET /api/aircraft/{icao24}/enrich.</summary>
public sealed record AircraftTypeResponse(
    string                Icao24,
    /// <summary>Certified noise levels of the type, null when there are none.</summary>
    NoiseDataResponse?    NoiseData,
    /// <summary>The type the levels were found with.</summary>
    string?               NoiseQueryString,
    /// <summary>Who gave that type: "registry", "photo" or "none".</summary>
    string                TypeSource,
    /// <summary>Origin and destination, null when unknown.</summary>
    FlightRouteInfo?      FlightRoute,
    /// <summary>The aircraft in the registry shipped with the application, null when it is not there.</summary>
    CsvAircraftRecord?    Metadata
);

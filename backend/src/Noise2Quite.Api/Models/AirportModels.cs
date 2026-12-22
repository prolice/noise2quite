namespace Noise2Quite.Api.Models;

/// <summary>One airport record parsed from airports.dat (OpenFlights format).</summary>
public sealed record AirportRecord(
    string Icao,
    string Iata,
    string Name,
    string City,
    string Country,
    double Lat,
    double Lon,
    string Type,
    /// <summary>IANA timezone identifier, e.g. "Europe/Brussels". Empty string if not available.</summary>
    string Timezone,
    /// <summary>Elevation above mean sea level (m). Null when not available.</summary>
    double? ElevationM = null
);

/// <summary>
/// The currently active airport — the single source of truth for the
/// monitoring centre, bounding box, and VNP file to load.
/// Changed at runtime via PUT /api/airports/active.
/// </summary>
public sealed class ActiveAirport
{
    public string Icao     { get; set; } = "EBCI";
    public string Name     { get; set; } = "Brussels South Charleroi Airport";
    public string City     { get; set; } = "Charleroi";
    public string Country  { get; set; } = "Belgium";
    public double Lat      { get; set; } = 50.4592;
    public double Lon      { get; set; } = 4.4525;
    public double RadiusKm { get; set; } = 70.0;
    /// <summary>Elevation above mean sea level (m). EBCI: 614 ft.</summary>
    public double ElevationM { get; set; } = 614 * 0.3048;
    /// <summary>
    /// Height of sea level above the WGS-84 ellipsoid (m), from the AIP. EBCI: 151 ft.
    /// Null when not known: satellite altitudes are then not used.
    /// </summary>
    public double? GeoidUndulationM { get; set; } = EbciGeoidUndulationM;
    public const double EbciGeoidUndulationM = 151 * 0.3048;
    /// <summary>IANA timezone identifier, e.g. "Europe/Brussels".</summary>
    public string Timezone { get; set; } = "Europe/Brussels";

    /// <summary>Pre-computed bounding box corners.</summary>
    public double Lamin   { get; set; } = 49.830200;
    public double Lomin   { get; set; } =  2.916284;
    public double Lamax   { get; set; } = 51.088400;
    public double Lomax   { get; set; } =  5.988716;

    /// <summary>Recompute bounding box from Lat/Lon/RadiusKm.</summary>
    public void RecomputeBbox()
    {
        const double kmPerDegLat = 111.32;
        var dLat = RadiusKm / kmPerDegLat;
        var dLon = RadiusKm / (kmPerDegLat * Math.Cos(Lat * Math.PI / 180.0));
        Lamin = Math.Round(Lat - dLat, 6);
        Lomin = Math.Round(Lon - dLon, 6);
        Lamax = Math.Round(Lat + dLat, 6);
        Lomax = Math.Round(Lon + dLon, 6);
    }
}

/// <summary>DTO returned by GET /api/airports/search and GET /api/airports/{icao}.</summary>
public sealed record AirportDto(
    string Icao,
    string Iata,
    string Name,
    string City,
    string Country,
    double Lat,
    double Lon,
    bool   HasVnpFile,
    /// <summary>IANA timezone identifier, e.g. "Europe/Brussels". Empty string if unknown.</summary>
    string Timezone = ""
);

/// <summary>Request body for PUT /api/airports/active.</summary>
public sealed record SetActiveAirportRequest(
    string Icao,
    double RadiusKm = 70.0
);

/// <summary>Response returned by PUT /api/airports/active and GET /api/airports/active.</summary>
public sealed record ActiveAirportDto(
    string Icao,
    string Name,
    string City,
    string Country,
    double Lat,
    double Lon,
    double RadiusKm,
    double Lamin,
    double Lomin,
    double Lamax,
    double Lomax,
    bool   HasVnpFile,
    int    VnpCount,
    /// <summary>IANA timezone identifier, e.g. "Europe/Brussels". Empty string if unknown.</summary>
    string Timezone = ""
);




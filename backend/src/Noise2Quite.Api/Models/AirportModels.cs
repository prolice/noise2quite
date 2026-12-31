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

/// <summary>One direction of a runway, where it begins.</summary>
/// <param name="Bearing">Degrees from true north, in the direction of use.</param>
public sealed record RunwayEnd(string Id, double Lat, double Lon, double Bearing, double? ElevationFt = null);
public sealed record AirportRunway(string Id, double LengthM, double? WidthM, IReadOnlyList<RunwayEnd> Ends);

/// <summary>
/// What the site knows of one airport. The code is the same everywhere: whatever differs is here, or in the data named
/// after the airport (stations, ground map, routes). What is null is not known, and what depends on it is not shown.
/// </summary>
public sealed record AirportSheet
{
    public string  Icao     { get; init; } = "";
    public string? Iata     { get; init; }
    public string  Name     { get; init; } = "";
    public string  City     { get; init; } = "";
    public string  Country  { get; init; } = "";
    public double  Lat      { get; init; }
    public double  Lon      { get; init; }
    /// <summary>IANA name. The days and hours of the site are those of the airport.</summary>
    public string  Timezone { get; init; } = "";
    /// <summary>Elevation above mean sea level (m).</summary>
    public double  ElevationM { get; init; }
    /// <summary>
    /// Height of sea level above the WGS-84 ellipsoid (m), from the AIP.
    /// Null when not known: satellite altitudes are then not used.
    /// </summary>
    public double? GeoidUndulationM { get; init; }
    /// <summary>Half of the side of the area shown.</summary>
    public double  RadiusKm { get; init; } = 70;
    public IReadOnlyList<AirportRunway> Runways { get; init; } = [];
    /// <summary>Visitors may choose it. Otherwise only administrators see it, while they prepare it.</summary>
    public bool    Open     { get; init; }
    /// <summary>The night agent saves its flights and computes its noise. Without it, the airport only has what is already saved.</summary>
    public bool    Nightly  { get; init; }

    /// <summary>Why this sheet cannot be used, null when it can.</summary>
    public string? Error()
    {
        if (!IsCode(Icao)) return "Give the four characters of the airport.";
        if (Name.Trim() is not { Length: > 0 and <= 120 }) return "Give the name of the airport, in 120 characters at most.";
        if (City.Length > 80 || Country.Length > 80 || Iata is { Length: not 3 }) return "The city, the country or the IATA code is not valid.";
        if (!(Math.Abs(Lat) <= 85) || !(Math.Abs(Lon) <= 180) || Lat == 0 && Lon == 0) return "The position of the airport is not valid.";
        if (Timezone.Length == 0 || !TimeZoneInfo.TryFindSystemTimeZoneById(Timezone, out _)) return "The time zone is not known.";
        if (!(ElevationM is >= -430 and <= 5000)) return "The elevation must be between -430 and 5000 m.";
        if (GeoidUndulationM is { } g && !(g is >= -110 and <= 90)) return "The height of the geoid must be between -110 and 90 m.";
        if (!(RadiusKm is >= 10 and <= 300)) return "The radius must be between 10 and 300 km.";
        if (Runways.Count > 12) return "An airport has 12 runways at most.";
        foreach (var r in Runways)
        {
            if (r.Id.Length is 0 or > 9 || !(r.LengthM is >= 200 and <= 7000) || r.WidthM is { } w && !(w is >= 5 and <= 200)) return "A runway needs a name and a length between 200 and 7000 m.";
            if (r.Ends.Count != 2 || r.Ends.Any(e => e.Id.Length is 0 or > 4 || !(e.Bearing is >= 0 and <= 360)
                || !(Math.Abs(e.Lat - Lat) < 0.5) || !(Math.Abs(e.Lon - Lon) * Math.Cos(Lat * Math.PI / 180) < 0.5))) return "A runway needs its two ends, near the airport.";
        }
        return null;
    }

    private static bool IsCode(string icao) => icao.Length == 4 && icao.All(c => char.IsAsciiLetterUpper(c) || char.IsAsciiDigit(c));
}

/// <summary>
/// The airport that a request or a computation is about, from its <see cref="AirportSheet"/>. Never changed:
/// a computation that started with one airport ends with it.
/// </summary>
public sealed record ActiveAirport
{
    public string  Icao       { get; init; } = "EBCI";
    public string  Name       { get; init; } = "Brussels South Charleroi Airport";
    public string  City       { get; init; } = "Charleroi";
    public string  Country    { get; init; } = "Belgium";
    public double  Lat        { get; init; } = 50.4592;
    public double  Lon        { get; init; } = 4.4525;
    public double  RadiusKm   { get; init; } = 70.0;
    public double  ElevationM { get; init; } = 614 * 0.3048;
    public double? GeoidUndulationM { get; init; }
    public string  Timezone   { get; init; } = "Europe/Brussels";
    public bool    Open       { get; init; } = true;
    public bool    Nightly    { get; init; } = true;
    public IReadOnlyList<AirportRunway> Runways { get; init; } = [];
    public string? Iata       { get; init; }

    public AirportSheet Sheet => new()
    {
        Icao = Icao, Iata = Iata, Name = Name, City = City, Country = Country, Lat = Lat, Lon = Lon, RadiusKm = RadiusKm,
        ElevationM = ElevationM, GeoidUndulationM = GeoidUndulationM, Timezone = Timezone, Open = Open, Nightly = Nightly, Runways = Runways,
    };

    private const double KmPerDegLat = 111.32;
    public double Lamin => Math.Round(Lat - RadiusKm / KmPerDegLat, 6);
    public double Lamax => Math.Round(Lat + RadiusKm / KmPerDegLat, 6);
    public double Lomin => Math.Round(Lon - RadiusKm / (KmPerDegLat * Math.Cos(Lat * Math.PI / 180.0)), 6);
    public double Lomax => Math.Round(Lon + RadiusKm / (KmPerDegLat * Math.Cos(Lat * Math.PI / 180.0)), 6);

    public static ActiveAirport Of(AirportSheet s) => new()
    {
        Icao = s.Icao, Iata = s.Iata, Name = s.Name, City = s.City, Country = s.Country, Lat = s.Lat, Lon = s.Lon, RadiusKm = s.RadiusKm,
        ElevationM = s.ElevationM, GeoidUndulationM = s.GeoidUndulationM, Timezone = s.Timezone, Open = s.Open, Nightly = s.Nightly, Runways = s.Runways,
    };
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

/// <summary>Response returned by GET /api/airports (those a visitor may choose) and GET /api/airports/active (that of the request).</summary>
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
    string Timezone = "",
    string? Iata = null,
    /// <summary>The live traffic is that of this airport.</summary>
    bool Live = false,
    /// <summary>What is known of it: the site hides what depends on the rest.</summary>
    AirportKnows? Knows = null,
    IReadOnlyList<AirportRunway>? Runways = null,
    /// <summary>Latitude and longitude of the public stations.</summary>
    IReadOnlyList<double[]>? Stations = null
);

/// <param name="Forecast">The ground map gives the main runway, which the forecast needs.</param>
public sealed record AirportKnows(bool Stations, bool Ground, bool Runways, bool SatelliteAltitude, bool Forecast);

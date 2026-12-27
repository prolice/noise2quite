namespace Noise2Quite.Api.Models;

// ─── Configuration ────────────────────────────────────────────────────────────

/// <summary>
/// Bound from appsettings.OpenSky.json → "OpenSky" section.
/// ClientId / ClientSecret are sensitive – keep the file out of source control.
/// </summary>
public sealed class OpenSkyOptions
{
    public const string Section = "OpenSky";

    /// <summary>OAuth2 token endpoint (Keycloak on OpenSky infrastructure).</summary>
    public string TokenUrl { get; init; } = "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token";

    /// <summary>Base URL of the OpenSky REST API.</summary>
    public string ApiBaseUrl { get; init; } = "https://opensky-network.org/api";

    public string ClientId     { get; init; } = string.Empty;
    public string ClientSecret { get; init; } = string.Empty;
}

// ─── OpenSky API response models ──────────────────────────────────────────────

/// <summary>
/// Raw response from GET /api/states/all.
/// "states" is a jagged array – each inner array is a state vector (see below).
/// </summary>
public sealed record OpenSkyStatesResponse(
    int?             Time,
    List<List<object?>>? States
);

/// <summary>
/// A single aircraft state vector parsed from the raw jagged array.
/// Index mapping follows the OpenSky REST API documentation.
/// </summary>
public sealed record AircraftState(
    string  Icao24,
    string? Callsign,
    string? OriginCountry,
    double? Longitude,
    double? Latitude,
    double? BaroAltitude,    // metres; pressure altitude as received, above sea level after AltitudeService
    double? Velocity,        // ground speed (m/s)
    double? TrueTrack,       // degrees (heading, 0=North, CW)
    bool    OnGround,
    /// <summary>Vertical rate (m/s). Positive = climbing, negative = descending. Null when not available.</summary>
    double? VerticalRate = null,
    /// <summary>On the ground at takeoff power. Set by <see cref="Services.NoiseTrafficSampler"/>, never by OpenSky.</summary>
    bool    TakeoffRoll = false,
    /// <summary>When the aircraft was at this position. Null when OpenSky does not say.</summary>
    DateTime? PositionTimeUtc = null,
    /// <summary>Satellite altitude (m above the WGS-84 ellipsoid), as received.</summary>
    double? GeoAltitude = null,
    /// <summary>ADS-B emitter category: A3 for an airliner, C2 for a service vehicle. Null when unknown.</summary>
    string? Category = null,
    /// <summary>Change of the ground speed (m/s²), from the samples around. Set by <see cref="Services.NoiseTrafficSampler"/>. Null when unknown.</summary>
    double? Acceleration = null
)
{
    /// <summary>Parses one raw state-vector array returned by the OpenSky API.</summary>
    public static AircraftState? TryParse(List<object?> raw)
    {
        if (raw is not { Count: >= 11 }) return null;

        var icao24 = raw[0]?.ToString();
        if (string.IsNullOrWhiteSpace(icao24)) return null;

        return new AircraftState(
            Icao24:       icao24,
            Callsign:     raw[1]?.ToString()?.Trim(),
            OriginCountry: raw[2]?.ToString(),
            Longitude:    TryDouble(raw[5]),
            Latitude:     TryDouble(raw[6]),
            BaroAltitude: TryDouble(raw[7]),
            Velocity:     TryDouble(raw[9]),
            TrueTrack:    TryDouble(raw[10]),
            OnGround:     raw[8] is System.Text.Json.JsonElement je && je.GetBoolean(),
            // OpenSky index 11 = vertical rate (m/s); present in most responses
            VerticalRate: raw.Count > 11 ? TryDouble(raw[11]) : null,
            // Index 3 = time of the position. Index 4 is the last message of any kind.
            PositionTimeUtc: TryDouble(raw[3]) is { } t ? DateTime.UnixEpoch.AddSeconds(t) : null,
            GeoAltitude: raw.Count > 13 ? TryDouble(raw[13]) : null,
            Category: raw.Count > 17 && TryDouble(raw[17]) is { } c ? CategoryCode((int)c) : null
        );
    }

    /// <summary>
    /// OpenSky numbers the categories: 2 to 8 are A1 to A7, 9 to 15 are B1 to B7 and 16 up are C1 up.
    /// 0 and 1 mean that there is no information.
    /// </summary>
    private static string? CategoryCode(int number) => number switch
    {
        >= 2 and <= 8   => $"A{number - 1}",
        >= 9 and <= 15  => $"B{number - 8}",
        >= 16 and <= 20 => $"C{number - 15}",
        _               => null,
    };

    private static double? TryDouble(object? v) =>
        v is System.Text.Json.JsonElement e && e.ValueKind == System.Text.Json.JsonValueKind.Number
            ? e.GetDouble()
            : null;
}

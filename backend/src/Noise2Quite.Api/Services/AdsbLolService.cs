using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>Bound from the "AdsbLol" section. The key is optional: without it, 500 requests a day.</summary>
public sealed class AdsbLolOptions
{
    public const string Section = "AdsbLol";

    public bool   Enabled { get; init; } = true;
    public string BaseUrl { get; init; } = "https://api.adsb.lol";
    public string ApiKey  { get; init; } = string.Empty;
}

/// <summary>Positions of the aircraft from adsb.lol (open data, ODbL 1.0: name them where it is shown).</summary>
public sealed class AdsbLolService(
    IHttpClientFactory clients, IOptions<AdsbLolOptions> opts, ILogger<AdsbLolService> log)
{
    private const double FootM = 0.3048, KnotMs = 1852.0 / 3600;

    public RequestQuota Quota { get; } = new("adsb.lol", log);

    public bool IsAvailable => opts.Value.Enabled && !Quota.IsLimited;

    /// <summary>Aircraft inside the box, in the units of OpenSky. Null when there is no answer.</summary>
    public async Task<IReadOnlyList<AircraftState>?> GetStatesAsync(
        double lamin, double lomin, double lamax, double lomax, CancellationToken ct = default)
    {
        if (!IsAvailable) return null;

        // They only know circles: take the one around the box, then keep the box.
        double lat = (lamin + lamax) / 2, lon = (lomin + lomax) / 2;
        var radiusNm = Math.Min(250, (int)Math.Ceiling(Math.Max(
            Common.Geo.HaversineKm(lat, lon, lamin, lomin), Common.Geo.HaversineKm(lat, lon, lamax, lomin)) / 1.852));

        using var request = new HttpRequestMessage(HttpMethod.Get, string.Create(CultureInfo.InvariantCulture,
            $"{opts.Value.BaseUrl.TrimEnd('/')}/v2/point/{lat:F4}/{lon:F4}/{radiusNm}"));
        if (opts.Value.ApiKey is { Length: > 0 } key) request.Headers.Add("x-api-key", key);

        try
        {
            using var response = await clients.CreateClient(nameof(AdsbLolService)).SendAsync(request, ct);
            Quota.Record(response);
            if (!response.IsSuccessStatusCode)
            {
                log.LogWarning("[adsb.lol] API returned {Status}.", response.StatusCode);
                return null;
            }
            var answer = await response.Content.ReadFromJsonAsync<Answer>(ct);
            if (answer?.Aircraft is not { } aircraft) return null;

            var utc = DateTimeOffset.FromUnixTimeMilliseconds((long)answer.Now).UtcDateTime;
            return aircraft.Select(a => ToState(a, utc)).OfType<AircraftState>()
                .Where(a => a.Latitude >= lamin && a.Latitude <= lamax && a.Longitude >= lomin && a.Longitude <= lomax)
                .ToList();
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            log.LogWarning(ex, "[adsb.lol] Request failed.");
            return null;
        }
    }

    private static AircraftState? ToState(Aircraft a, DateTime utc)
    {
        // "~" marks an address that is not the one of the aircraft.
        if (a.Hex is not { Length: 6 } hex || hex[0] == '~' || a.Lat is null || a.Lon is null) return null;

        var onGround = a.AltBaro is { ValueKind: JsonValueKind.String } s && s.GetString() == "ground";
        double? baroFt = a.AltBaro is { ValueKind: JsonValueKind.Number } n ? n.GetDouble() : null;
        return new AircraftState(
            Icao24:          hex.ToLowerInvariant(),
            Callsign:        a.Flight?.Trim(),
            OriginCountry:   null,
            Longitude:       a.Lon,
            Latitude:        a.Lat,
            BaroAltitude:    baroFt * FootM,
            Velocity:        a.Speed * KnotMs,
            TrueTrack:       a.Track ?? a.TrueHeading,
            OnGround:        onGround,
            VerticalRate:    (a.BaroRate ?? a.GeomRate) * FootM / 60,
            PositionTimeUtc: utc.AddSeconds(-(a.SeenPos ?? 0)),
            GeoAltitude:     a.AltGeom * FootM,
            // A0, B0 and C0 mean that there is no information.
            Category:        a.Category is { Length: 2 } c && c[1] != '0' ? c : null);
    }

    private sealed record Answer(
        [property: JsonPropertyName("now")] double Now,
        [property: JsonPropertyName("ac")]  List<Aircraft>? Aircraft);

    /// <summary>Feet, knots and feet per minute. alt_geom is above the WGS-84 ellipsoid, like at OpenSky.</summary>
    private sealed record Aircraft(
        [property: JsonPropertyName("hex")]          string?      Hex,
        [property: JsonPropertyName("flight")]       string?      Flight,
        [property: JsonPropertyName("category")]     string?      Category,
        [property: JsonPropertyName("lat")]          double?      Lat,
        [property: JsonPropertyName("lon")]          double?      Lon,
        [property: JsonPropertyName("alt_baro")]     JsonElement? AltBaro,
        [property: JsonPropertyName("alt_geom")]     double?      AltGeom,
        [property: JsonPropertyName("gs")]           double?      Speed,
        [property: JsonPropertyName("track")]        double?      Track,
        [property: JsonPropertyName("true_heading")] double?      TrueHeading,
        [property: JsonPropertyName("baro_rate")]    double?      BaroRate,
        [property: JsonPropertyName("geom_rate")]    double?      GeomRate,
        [property: JsonPropertyName("seen_pos")]     double?      SeenPos);
}

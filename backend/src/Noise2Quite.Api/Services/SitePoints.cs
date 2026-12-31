using System.Text.Json;
using Noise2Quite.Api.Common;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

public static class SitePoints
{
    /// <summary>The public stations of the site near an airport, for who has no database: Noise2Quite.TrackAgent.</summary>
    public static async Task<IReadOnlyList<VirtualNoisePoint>> ReadAsync(HttpClient http, string siteApi, double lat, double lon, double radiusKm, CancellationToken ct)
        => Read(await GetAsync(http, siteApi, "/api/points", ct), lat, lon, radiusKm);

    public static async Task<string> GetAsync(HttpClient http, string siteApi, string path, CancellationToken ct)
    {
        // The API sleeps without visitors: it can take a minute to wake up.
        for (var attempt = 1; ; attempt++)
            try
            {
                using var answer = await http.GetAsync(siteApi.TrimEnd('/') + path, ct);
                answer.EnsureSuccessStatusCode();
                return await answer.Content.ReadAsStringAsync(ct);
            }
            catch (Exception ex) when (attempt < 4 && !ct.IsCancellationRequested && ex is HttpRequestException { StatusCode: not System.Net.HttpStatusCode.NotFound } or TaskCanceledException)
            {
                await Task.Delay(TimeSpan.FromSeconds(20), ct);
            }
    }

    /// <summary>An administrator can show another airport on the site: its stations are left out.</summary>
    public static IReadOnlyList<VirtualNoisePoint> Read(string json, double lat, double lon, double radiusKm)
    {
        using var points = JsonDocument.Parse(json);
        return points.RootElement.GetProperty("features").EnumerateArray().Select(f =>
        {
            var (at, p) = (f.GetProperty("geometry").GetProperty("coordinates"), f.GetProperty("properties"));
            return new VirtualNoisePoint(p.GetProperty("id").GetString()!, p.GetProperty("name").GetString()!, at[1].GetDouble(), at[0].GetDouble(),
                p.GetProperty("enabled").GetBoolean(), p.GetProperty("influenceRadiusKm").GetDouble(), p.GetProperty("coneHalfAngleDeg").GetDouble())
                {
                    GroundM  = p.TryGetProperty("groundM", out var ground) && ground.ValueKind == JsonValueKind.Number ? ground.GetDouble() : null,
                    Settings = p.TryGetProperty("settings", out var settings) && settings.ValueKind == JsonValueKind.Object
                        ? settings.Deserialize<StationSettings>(JsonSerializerOptions.Web)! : StationSettings.Default,
                };
        }).Where(p => Geo.HaversineKm(lat, lon, p.Lat, p.Lon) <= radiusKm).ToList();
    }
}

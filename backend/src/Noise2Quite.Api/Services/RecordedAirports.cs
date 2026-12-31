using System.Net;
using System.Text.Json;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>An airport that the night agent records, with all it needs to compute its noise as the site does.</summary>
/// <param name="Ground">The ground map read online. Null: the shipped one, or none.</param>
/// <param name="Points">Its public stations, as in GET /api/points.</param>
public sealed record RecordedAirport(AirportSheet Sheet, string? Ground, JsonElement Points);

/// <summary>Which airports are recorded at night: chosen on the site (<see cref="AirportSheet.Nightly"/>), asked by Noise2Quite.TrackAgent.</summary>
public static class RecordedAirports
{
    public static IReadOnlyList<RecordedAirport> Of(Airports airports, PointsDataService points, JsonSerializerOptions json)
        => airports.All.Where(a => a.Nightly).Select(a =>
        {
            using var here = airports.Use(a);
            return new RecordedAirport(a.Sheet, airports.GroundOf(a.Icao), JsonSerializer.SerializeToElement(points.GetFeatureCollection(), json));
        }).ToList();

    /// <summary>For the agent: what the site says goes into <paramref name="airports"/> and <paramref name="points"/>.</summary>
    /// <param name="radiusKm">Stations further away hear nothing of what is saved.</param>
    public static async Task<IReadOnlyList<ActiveAirport>> ReadAsync(HttpClient http, string siteApi, Airports airports, PointsDataService points, double radiusKm, CancellationToken ct)
    {
        string? json;
        try { json = await SitePoints.GetAsync(http, siteApi, "/api/airports/recorded", ct); }
        // A site older than this agent only knows its first airport.
        catch (HttpRequestException ex) when (ex.StatusCode == HttpStatusCode.NotFound) { json = null; }
        if (json is null)
        {
            var first = airports.Default;
            points.Use(await SitePoints.ReadAsync(http, siteApi, first.Lat, first.Lon, radiusKm, ct));
            return [first];
        }

        var given = JsonSerializer.Deserialize<List<RecordedAirport>>(json, JsonSerializerOptions.Web) ?? [];
        airports.Take(given.Select(g => (g.Sheet, g.Ground)).ToList());
        var found = new List<ActiveAirport>();
        foreach (var g in given)
        {
            if (g.Sheet.Error() is not null || airports.Find(g.Sheet.Icao) is not { } airport) continue;
            using var here = airports.Use(airport);
            points.Use(SitePoints.Read(g.Points.GetRawText(), airport.Lat, airport.Lon, radiusKm));
            found.Add(airport);
        }
        return found;
    }
}

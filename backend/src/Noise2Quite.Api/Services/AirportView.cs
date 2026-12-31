using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>What a browser is told about an airport: enough to show it, and to hide what is not known of it.</summary>
public sealed class AirportView(Airports airports, PointsDataService points, AirportGround grounds, IConfiguration settings)
{
    private readonly bool _live = settings.GetValue("Live:Enabled", true);

    public IReadOnlyList<ActiveAirportDto> Open() => airports.Open.Select(Of).ToList();

    public ActiveAirportDto Of(ActiveAirport a)
    {
        using var here = airports.Use(a);
        var stations = points.VisibleTo(null).Where(p => p.Enabled).ToList();
        var ground   = grounds.Of(a.Icao);
        return new(a.Icao, a.Name, a.City, a.Country, a.Lat, a.Lon, a.RadiusKm, a.Lamin, a.Lomin, a.Lamax, a.Lomax,
            stations.Count > 0, points.VisibleTo(null).Count, a.Timezone, a.Iata, _live && a.Icao == airports.Default.Icao,
            new(stations.Count > 0, ground is not null, a.Runways.Count > 0, a.GeoidUndulationM is not null, ground?.Runways.Count > 0 && stations.Count > 0),
            a.Runways, stations.Select(p => new[] { Math.Round(p.Lat, 4), Math.Round(p.Lon, 4) }).ToList());
    }
}

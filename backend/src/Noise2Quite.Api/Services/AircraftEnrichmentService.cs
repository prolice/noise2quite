using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Gathers what the aircraft card shows: the registry, the certified noise levels of the type and
/// the route. The levels follow the same rule as the noise computation.
/// </summary>
public sealed class AircraftEnrichmentService(
    NoiseDataService                   noise,
    FlightRouteService                 routes,
    AircraftRegistryService         registry,
    ILogger<AircraftEnrichmentService> log)
{
    /// <param name="typeHint">Type written on the photo, for aircraft missing from the registry.</param>
    /// <param name="withRoute">False for a past flight: the route found here is the one of now.</param>
    public async Task<AircraftTypeResponse> EnrichAsync(
        string icao24, string? typeHint, string? callsign = null, bool withRoute = true, CancellationToken ct = default)
    {
        var record = registry.Lookup(icao24);
        var levels = record is null ? null : noise.ForAircraft(record.Typecode, record.Model);
        var source = levels is null ? "none" : "registry";

        // The registry decides when it knows the type, even if that type has no certified level.
        if (levels is null && record?.Typecode is null && !string.IsNullOrWhiteSpace(typeHint))
        {
            levels = noise.ForAircraft(typeHint.Trim(), typeHint.Trim());
            if (levels is not null) source = "photo";
        }

        return new AircraftTypeResponse(
            Icao24:           icao24,
            NoiseData:        levels,
            NoiseQueryString: levels?.MatchedType,
            TypeSource:       source,
            FlightRoute:      withRoute ? await RouteAsync(icao24, callsign, ct) : null,
            Metadata:         record);
    }

    private async Task<FlightRouteInfo?> RouteAsync(string icao24, string? callsign, CancellationToken ct)
    {
        try { return await routes.GetAsync(icao24, callsign, ct); }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            log.LogWarning(ex, "[Enrichment] Route failed {Icao24}.", icao24);
            return null;
        }
    }
}

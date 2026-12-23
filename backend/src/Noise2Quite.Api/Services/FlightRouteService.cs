using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Origin and destination of an aircraft: the usual route of its callsign when the track agrees
/// with it, otherwise what OpenSky says, which costs 30 credits.
/// </summary>
public sealed class FlightRouteService(
    RouteTableService        table,
    AirportsDatService       airports,
    TrajectoryStoreService   tracks,
    OpenSkyFlightInfoService openSky)
{
    public async Task<FlightRouteInfo?> GetAsync(string icao24, string? callsign, CancellationToken ct = default)
        => Usual(icao24, callsign) ?? await openSky.GetFlightRouteAsync(icao24, callsign, ct);

    private FlightRouteInfo? Usual(string icao24, string? callsign)
    {
        if (string.IsNullOrWhiteSpace(callsign) || table.Find(callsign) is not { } stops) return null;
        if (tracks.GetTrajectory(icao24) is not { } trajectory) return null;

        IReadOnlyList<TrajectoryPoint> track;
        lock (trajectory) track = trajectory.WithGround(tracks.Level, DateTime.MinValue, DateTime.MaxValue);

        if (RouteCheck.Leg(stops.Select(airports.FindByIcao).ToList(), track) is not { } leg) return null;
        return new FlightRouteInfo(
            Icao24:             icao24.Trim().ToUpperInvariant(),
            Callsign:           callsign.Trim(),
            OriginAirport:      airports.Describe(leg.From.Icao),
            DestinationAirport: airports.Describe(leg.To.Icao),
            FirstSeen:          null,
            LastSeen:           null,
            Provider:           "Virtual Radar Server",
            Note:               "Usual route of this callsign, checked against the track.");
    }
}

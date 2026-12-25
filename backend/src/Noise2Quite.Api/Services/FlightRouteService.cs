using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Origin and destination of an aircraft: the usual route of its callsign when the track agrees
/// with it, otherwise what OpenSky says, which costs 30 credits.
/// </summary>
public sealed class FlightRouteService(
    RouteTableService        table,
    AirportsDatService       airports,
    TrajectoryStoreService   tracks,
    OpenSkyFlightInfoService openSky,
    IConfiguration           settings)
{
    /// <summary>Live:Enabled = false: nothing is asked to the live traffic sources, and "the flight of now" means nothing.</summary>
    private readonly bool _live = settings.GetValue("Live:Enabled", true);

    public async Task<FlightRouteInfo?> GetAsync(string icao24, string? callsign, CancellationToken ct = default)
        => Usual(icao24, callsign) ?? (_live ? await openSky.GetFlightRouteAsync(icao24, callsign, ct) : null);

    /// <summary>Route of a past flight. OpenSky is not asked: it would tell the flight of today.</summary>
    public FlightRouteInfo? OfPast(FlightTrack flight)
    {
        var track = TrackPoints.Read(flight.Points, flight.StartUtc).Select(p => new TrajectoryPoint(
            DateTime.UnixEpoch.AddSeconds(p.Utc), p.Lat, p.Lon, p.AltitudeM, p.SpeedKt * 0.514444, p.TrackDeg,
            OnGround: false, IsOutlier: false, p.VerticalRateFtMin * 0.00508)).ToList();
        var route = Usual(flight.Icao24, flight.Callsign, track);
        return flight.Kind switch
        {
            TrackKind.Arrival   when route?.DestinationAirport?.Icao != flight.Airport => null,
            TrackKind.Departure when route?.OriginAirport?.Icao      != flight.Airport => null,
            _ => route,
        };
    }

    private FlightRouteInfo? Usual(string icao24, string? callsign)
    {
        if (string.IsNullOrWhiteSpace(callsign) || tracks.GetTrajectory(icao24) is not { } trajectory) return null;

        IReadOnlyList<TrajectoryPoint> track;
        lock (trajectory) track = trajectory.WithGround(tracks.Level, DateTime.MinValue, DateTime.MaxValue);
        return Usual(icao24, callsign, track);
    }

    private FlightRouteInfo? Usual(string icao24, string? callsign, IReadOnlyList<TrajectoryPoint> track)
    {
        if (string.IsNullOrWhiteSpace(callsign) || table.Find(callsign) is not { } stops) return null;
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

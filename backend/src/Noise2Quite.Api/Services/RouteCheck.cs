using Noise2Quite.Api.Common;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>Tells whether an aircraft really flies the route its callsign usually has.</summary>
public static class RouteCheck
{
    private const double AtAirport_km = 10;

    /// <summary>Below this height, an aircraft that climbs or descends has just left or will soon land.</summary>
    private const double Low_m = 1500;

    /// <summary>Clearly climbing or descending (m/s).</summary>
    private const double Vertical_ms = 1.5;

    /// <summary>Near an airport the heading follows the runway and the controllers, not the route.</summary>
    private const double Terminal_km = 100;

    private static readonly TimeSpan MaxGap = TimeSpan.FromMinutes(10);

    /// <summary>
    /// The part of the route being flown, or null when none matches the track, or when several do.
    /// </summary>
    /// <param name="stops">Airports in flying order. Null: position unknown, nothing can be checked.</param>
    /// <param name="track">Good samples of the aircraft in time order, ground included.</param>
    public static (AirportRecord From, AirportRecord To)? Leg(
        IReadOnlyList<AirportRecord?> stops, IReadOnlyList<TrajectoryPoint> track)
    {
        var flight = LastFlight(track);
        if (flight.Count == 0) return null;

        (AirportRecord, AirportRecord)? found = null;
        for (var i = 0; i + 1 < stops.Count; i++)
        {
            if (stops[i] is not { } from || stops[i + 1] is not { } to || !Fits(from, to, flight)) continue;
            if (found is not null) return null;
            found = (from, to);
        }
        return found;
    }

    /// <summary>
    /// The samples since the last take-off, with the last one on the ground before it. An aircraft
    /// lands and leaves again within the hour we keep, under another callsign.
    /// </summary>
    private static IReadOnlyList<TrajectoryPoint> LastFlight(IReadOnlyList<TrajectoryPoint> track)
    {
        var first = track.Count - 1;
        while (first > 0 && !track[first].OnGround
               && track[first].TimestampUtc - track[first - 1].TimestampUtc <= MaxGap) first--;
        return track.Skip(first).ToList();
    }

    private static bool Fits(AirportRecord from, AirportRecord to, IReadOnlyList<TrajectoryPoint> flight)
    {
        var last = flight[^1];
        if (last.OnGround) return Km(from, last) < AtAirport_km || Km(to, last) < AtAirport_km;

        return flight.All(p => p.OnGround ? Km(from, p) < AtAirport_km : OnTheWay(from, to, p))
            && GoesTowards(from, to, last);
    }

    private static bool OnTheWay(AirportRecord from, AirportRecord to, TrajectoryPoint p)
    {
        if (p.VerticalRateMs > Vertical_ms && TooFarForItsHeight(from, p)) return false;
        if (p.VerticalRateMs < -Vertical_ms && TooFarForItsHeight(to, p)) return false;
        return Km(from, p) + Km(to, p) < 1.1 * Geo.HaversineKm(from.Lat, from.Lon, to.Lat, to.Lon) + 100;
    }

    /// <summary>30 km for 1000 m: slightly more than a normal 3° descent, itself longer than a climb.</summary>
    private static bool TooFarForItsHeight(AirportRecord airport, TrajectoryPoint p)
        => p.AltM - (airport.ElevationM ?? 0) is { } height && height < Low_m
           && Km(airport, p) > AtAirport_km + 30 * Math.Max(0, height) / 1000;

    private static bool GoesTowards(AirportRecord from, AirportRecord to, TrajectoryPoint p)
    {
        if (p.TrackDeg is not { } track || Km(from, p) < Terminal_km || Km(to, p) < Terminal_km) return true;
        var gap = Math.Abs(track - Geo.BearingDeg(p.Lat, p.Lon, to.Lat, to.Lon)) % 360;
        return Math.Min(gap, 360 - gap) < 90;
    }

    private static double Km(AirportRecord airport, TrajectoryPoint p)
        => Geo.HaversineKm(airport.Lat, airport.Lon, p.Lat, p.Lon);
}

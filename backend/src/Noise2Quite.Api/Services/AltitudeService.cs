using System.Collections.Concurrent;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Turns the altitudes reported by the aircraft into altitudes above sea level.
///
/// The satellite altitude is used when there is one: it does not depend on the weather. It is
/// measured from the WGS-84 ellipsoid, so the geoid undulation is subtracted. Otherwise the
/// pressure altitude is used, corrected with the last known gap between both for that aircraft
/// so that its altitude does not jump, or with the QNH when no gap is known.
/// </summary>
public sealed class AltitudeService(AirportSwitchService airports, MetarService metar)
{
    /// <summary>The gap changes with the weather and the altitude: an old one is not kept.</summary>
    private static readonly TimeSpan GapLifetime = TimeSpan.FromMinutes(5);

    /// <summary>
    /// Largest credible gap (m). A very cold or warm day plus extreme pressure gives about
    /// 1200 m at cruise level. Beyond that, the satellite altitude is wrong.
    /// </summary>
    private const double MaxGap_m = 1500;

    private readonly ConcurrentDictionary<string, (double Gap_m, DateTime Utc)> _gaps = new();

    /// <summary>Copies of <paramref name="states"/> whose BaroAltitude is above sea level.</summary>
    public IReadOnlyList<AircraftState> ToSeaLevel(IReadOnlyList<AircraftState> states, DateTime utc)
        => ToSeaLevel(states, utc, airports.Current.GeoidUndulationM, metar.CurrentMeteo.Qnh_hPa);

    public IReadOnlyList<AircraftState> ToSeaLevel(
        IReadOnlyList<AircraftState> states, DateTime utc, double? geoidUndulation_m, double? qnh_hPa)
    {
        foreach (var (icao24, gap) in _gaps)
            if (utc - gap.Utc > GapLifetime) _gaps.TryRemove(icao24, out _);

        return states
            .Select(ac => ac with { BaroAltitude = Altitude(ac, utc, geoidUndulation_m, qnh_hPa) })
            .ToList();
    }

    /// <summary>
    /// Altitude above sea level (m) of each point of a past flight, with the weather of that time.
    /// One flight only: nothing is shared with the live traffic.
    /// </summary>
    public IReadOnlyList<double?> OfPast(FlightTrack flight, IReadOnlyList<WeatherReport> weather)
    {
        var past = new AltitudeService(airports, metar);
        var qnh  = weather.Where(w => w.Utc <= DateTimeOffset.FromUnixTimeSeconds(flight.StartUtc).UtcDateTime)
            .Select(w => Qnh(w.Metar)).LastOrDefault(q => q is not null) ?? weather.Select(w => Qnh(w.Metar)).FirstOrDefault(q => q is not null);
        return TrackPoints.Read(flight.Points, flight.StartUtc)
            .Select(p =>
            {
                var utc = DateTimeOffset.FromUnixTimeMilliseconds((long)(p.Utc * 1000)).UtcDateTime;
                foreach (var (icao24, gap) in past._gaps) if (utc - gap.Utc > GapLifetime) past._gaps.TryRemove(icao24, out _);
                return past.Altitude(new AircraftState(flight.Icao24, null, null, p.Lon, p.Lat, p.PressureFt * 0.3048, null, null, false,
                    GeoAltitude: p.SatelliteFt * 0.3048), utc, airports.Current.GeoidUndulationM, qnh);
            }).ToList();
    }

    private static double? Qnh(string metar)
        => System.Text.RegularExpressions.Regex.Match(metar, @"\bQ(\d{4})\b") is { Success: true } m ? double.Parse(m.Groups[1].Value) : null;

    private double? Altitude(AircraftState ac, DateTime utc, double? geoidUndulation_m, double? qnh_hPa)
    {
        var satellite = ac.GeoAltitude - geoidUndulation_m;
        if (ac.BaroAltitude is not { } pressure) return satellite;

        if (satellite - pressure is { } gap && Math.Abs(gap) <= MaxGap_m)
        {
            _gaps[ac.Icao24] = (gap, utc);
            return satellite;
        }
        return pressure + (_gaps.TryGetValue(ac.Icao24, out var last)
            ? last.Gap_m
            : AircraftHeight.PressureCorrection_m(qnh_hPa));
    }
}

using Noise2Quite.Api.Common;

namespace Noise2Quite.Tracks;

/// <summary>Everything an aircraft did in a day, as received by adsb.lol.</summary>
public sealed record AircraftTrace(string Icao24, string? AircraftType, string? Registration, IReadOnlyList<TracePoint> Points)
{
    /// <summary>Callsigns with the time each one starts to be used.</summary>
    public IReadOnlyList<(double Utc, string Callsign)> Callsigns { get; init; } = [];
}

/// <summary>Which passages near an airport are kept.</summary>
/// <param name="RadiusKm">An aircraft is kept when it passes this close to the airport…</param>
/// <param name="MaxAltitudeFt">…below this altitude above sea level.</param>
/// <param name="TrackRadiusKm">Its track is cut at this distance.</param>
public sealed record TrackArea(double RadiusKm = 30, double MaxAltitudeFt = 11_000, double TrackRadiusKm = 40);

/// <summary>Cuts a trace into the passages near an airport.</summary>
public static class PassageFinder
{
    public const double MaxGapSeconds = 300;
    /// <summary>A track that starts or ends this close and this low took off or landed there.</summary>
    private const double RunwayKm = 10, RunwayHeightM = 700;

    public static List<FlightTrack> Find(
        AircraftTrace trace, string airport, double lat, double lon, double elevationM, TrackArea area)
    {
        var tracks  = new List<FlightTrack>();
        var passage = new List<TracePoint>();
        foreach (var p in trace.Points)
        {
            var near = Km(p) <= area.TrackRadiusKm;
            if (passage.Count > 0 && (!near || p.NewLeg || p.Utc - passage[^1].Utc > MaxGapSeconds)) Close();
            if (near) passage.Add(p);
        }
        Close();
        return tracks;

        double  Km(TracePoint p)     => Geo.HaversineKm(lat, lon, p.Lat, p.Lon);
        double? Height(TracePoint p) => p.AltitudeM - elevationM;
        bool    AtRunway(TracePoint p) => Km(p) <= RunwayKm && Height(p) <= RunwayHeightM;

        void Close()
        {
            var lowest = passage.Where(p => Km(p) <= area.RadiusKm).Min(Height);
            if (passage.Count > 1 && lowest + elevationM <= area.MaxAltitudeFt * 0.3048)
                tracks.Add(new FlightTrack
                {
                    Airport      = airport,
                    Icao24       = trace.Icao24,
                    Callsign     = trace.Callsigns.LastOrDefault(c => c.Utc <= passage[^1].Utc).Callsign,
                    AircraftType = trace.AircraftType,
                    Registration = trace.Registration,
                    Kind = (AtRunway(passage[0]), AtRunway(passage[^1])) switch
                    {
                        (true, true)  => TrackKind.Local,
                        (true, false) => TrackKind.Departure,
                        (false, true) => TrackKind.Arrival,
                        _             => TrackKind.Overflight,
                    },
                    StartUtc   = (long)Math.Floor(passage[0].Utc),
                    EndUtc     = (long)Math.Ceiling(passage[^1].Utc),
                    MinHeightM = (int)Math.Round(lowest!.Value),
                    PointCount = passage.Count,
                    Points     = TrackPoints.Write(passage),
                    Air        = TrackPoints.WriteAir(passage),
                });
            passage = [];
        }
    }
}

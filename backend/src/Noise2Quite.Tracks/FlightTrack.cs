namespace Noise2Quite.Tracks;

/// <summary>
/// One passage of one aircraft near an airport, kept as history. Times are Unix seconds.
/// </summary>
public sealed class FlightTrack
{
    public string  Airport      { get; set; } = string.Empty;
    public string  Icao24       { get; set; } = string.Empty;
    public string? Callsign     { get; set; }
    public string? AircraftType { get; set; }
    public string? Registration { get; set; }
    public TrackKind Kind       { get; set; }
    public long    StartUtc     { get; set; }
    public long    EndUtc       { get; set; }
    /// <summary>Lowest height above the airport (m) within the watched circle.</summary>
    public int     MinHeightM   { get; set; }
    public int     PointCount   { get; set; }
    /// <summary>Written and read by <see cref="TrackPoints"/>.</summary>
    public byte[]  Points       { get; set; } = [];
    /// <summary>Speeds in the air at the same points (<see cref="TrackPoints.WriteAir"/>). Null: not sent, or saved before they were kept.</summary>
    public byte[]? Air          { get; set; }
    /// <summary>Not in the traces of the archive: made from <see cref="SnapshotTraces"/>.</summary>
    public bool    Rebuilt      { get; set; }

    /// <summary>The same passage, cut in two because the archives stop at midnight UTC.</summary>
    public FlightTrack JoinedWith(FlightTrack next)
    {
        var points = TrackPoints.Read(Points, StartUtc, Air);
        var last   = points[^1].Utc;
        points.AddRange(TrackPoints.Read(next.Points, next.StartUtc, next.Air).Where(p => p.Utc > last));
        return new FlightTrack
        {
            Airport = Airport, Icao24 = Icao24, Callsign = next.Callsign ?? Callsign,
            AircraftType = AircraftType ?? next.AircraftType, Registration = Registration ?? next.Registration,
            Kind = (Kind is TrackKind.Departure or TrackKind.Local, next.Kind is TrackKind.Arrival or TrackKind.Local) switch
            {
                (true, true)  => TrackKind.Local,
                (true, false) => TrackKind.Departure,
                (false, true) => TrackKind.Arrival,
                _             => TrackKind.Overflight,
            },
            StartUtc = StartUtc, EndUtc = Math.Max(EndUtc, next.EndUtc), MinHeightM = Math.Min(MinHeightM, next.MinHeightM),
            PointCount = points.Count, Points = TrackPoints.Write(points), Air = TrackPoints.WriteAir(points), Rebuilt = Rebuilt || next.Rebuilt,
        };
    }
}

public enum TrackKind { Overflight, Arrival, Departure, Local }

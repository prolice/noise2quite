namespace Noise2Quite.Tracks;

/// <summary>
/// Positions near the airport in the snapshots of the whole sky, every 10 to 30 s. They replace the
/// flights that are not in the traces of the archive: the levels of a day then stay within 0.5 dB
/// (24 December 2026, 84 aircraft, 17 stations).
/// </summary>
public sealed class SnapshotTraces
{
    /// <summary>With fewer positions than one every 30 s, the noise of a pass is not known well enough.</summary>
    private const double MaxStepSeconds = 30;
    /// <summary>Track and vertical rate are measured between two positions this close.</summary>
    private const double MaxSlopeSeconds = 60;

    private readonly Dictionary<string, List<TracePoint>> _points = [];
    private readonly Dictionary<string, List<(double Utc, string Callsign)>> _callsigns = [];

    public void Add(string icao24, TracePoint point)
    {
        if (!_points.TryGetValue(icao24, out var points)) _points[icao24] = points = [];
        points.Add(point);
    }

    /// <summary>Only of aircraft already seen near the airport: the others would be thousands.</summary>
    public void Name(string icao24, double utc, string callsign)
    {
        if (!_points.ContainsKey(icao24)) return;
        if (!_callsigns.TryGetValue(icao24, out var names)) _callsigns[icao24] = names = [];
        names.Add((utc, callsign));
    }

    /// <summary>Null when the positions are too few or too far apart.</summary>
    public AircraftTrace? Of(string icao24, string? type, string? registration)
    {
        if (!_points.TryGetValue(icao24, out var seen)) return null;

        // The files are not in the order of the day. A position repeated is an old one.
        var points = new List<TracePoint>();
        foreach (var p in seen.OrderBy(p => p.Utc))
            if (points.Count == 0 || p.Utc > points[^1].Utc && (p.Lat, p.Lon) != (points[^1].Lat, points[^1].Lon)) points.Add(p);
        var steps = points.Zip(points.Skip(1), (a, b) => b.Utc - a.Utc).Order().ToList();
        if (steps.Count == 0 || steps[steps.Count / 2] > MaxStepSeconds) return null;

        return new AircraftTrace(icao24, type, registration, points.Select((p, i) => WithSlope(points, p, i)).ToList())
        {
            Callsigns = _callsigns.GetValueOrDefault(icao24)?.OrderBy(c => c.Utc).ToList() ?? [],
        };
    }

    private static TracePoint WithSlope(List<TracePoint> points, TracePoint p, int i)
    {
        var a = i > 0 && p.Utc - points[i - 1].Utc <= MaxSlopeSeconds ? points[i - 1] : p;
        var b = i + 1 < points.Count && points[i + 1].Utc - p.Utc <= MaxSlopeSeconds ? points[i + 1] : p;
        if (a.Utc == b.Utc) return p;
        var (north, east) = (b.Lat - a.Lat, (b.Lon - a.Lon) * Math.Cos(p.Lat * Math.PI / 180));
        return p with
        {
            TrackDeg          = (Math.Atan2(east, north) * 180 / Math.PI + 360) % 360,
            VerticalRateFtMin = (int?)Math.Round((b.PressureFt - a.PressureFt) / (b.Utc - a.Utc) * 60 ?? 0),
        };
    }
}

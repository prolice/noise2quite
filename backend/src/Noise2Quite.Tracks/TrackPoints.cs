using System.IO.Compression;

namespace Noise2Quite.Tracks;

/// <summary>One point of a trace, in the units of adsb.lol. The altitudes are not corrected.</summary>
/// <param name="IndicatedKt">In the air around the aircraft, as its crew reads it. Like the next two, sent by some aircraft only.</param>
/// <param name="TrueKt">In the air around the aircraft. With <paramref name="Mach"/>, in some points of a trace only.</param>
public readonly record struct TracePoint(
    double Utc, double Lat, double Lon, int? PressureFt, int? SatelliteFt,
    double? SpeedKt, double? TrackDeg, int? VerticalRateFtMin, bool NewLeg = false,
    int? IndicatedKt = null, int? TrueKt = null, double? Mach = null)
{
    public double? AltitudeM => (PressureFt ?? SatelliteFt) * 0.3048;
}

/// <summary>Points of a track as stored in the database: 22 bytes each, then gzip.</summary>
public static class TrackPoints
{
    private const short None = short.MinValue;

    public static byte[] Write(IReadOnlyList<TracePoint> points)
    {
        using var buffer = new MemoryStream();
        using (var zip = new GZipStream(buffer, CompressionLevel.SmallestSize))
        using (var w = new BinaryWriter(zip))
            foreach (var p in points)
            {
                w.Write((float)(p.Utc - Math.Floor(points[0].Utc)));
                w.Write((int)Math.Round(p.Lat * 1e6));
                w.Write((int)Math.Round(p.Lon * 1e6));
                w.Write(Short(p.PressureFt));
                w.Write(Short(p.SatelliteFt));
                w.Write(Short(p.SpeedKt * 10));
                w.Write(Short(p.TrackDeg * 10));
                w.Write(Short(p.VerticalRateFtMin));
            }
        return buffer.ToArray();
    }

    /// <summary>The speeds in the air of the same points, kept apart: 6 bytes each, then gzip. Null when the aircraft sent none.</summary>
    public static byte[]? WriteAir(IReadOnlyList<TracePoint> points)
    {
        if (!points.Any(p => p.IndicatedKt is not null || p.TrueKt is not null || p.Mach is not null)) return null;
        using var buffer = new MemoryStream();
        using (var zip = new GZipStream(buffer, CompressionLevel.SmallestSize))
        using (var w = new BinaryWriter(zip))
            foreach (var p in points)
            {
                w.Write(Short(p.IndicatedKt));
                w.Write(Short(p.TrueKt));
                w.Write(Short(p.Mach * 1000));
            }
        return buffer.ToArray();
    }

    /// <param name="air">Written by <see cref="WriteAir"/>; the speeds in the air are left out without it.</param>
    public static List<TracePoint> Read(byte[] stored, long startUtc, byte[]? air = null)
    {
        var points = ReadPoints(stored, startUtc);
        if (air is null) return points;
        using var r = new BinaryReader(new GZipStream(new MemoryStream(air), CompressionMode.Decompress));
        for (var i = 0; i < points.Count; i++)
            points[i] = points[i] with { IndicatedKt = Number(r.ReadInt16()), TrueKt = Number(r.ReadInt16()), Mach = Number(r.ReadInt16()) / 1000.0 };
        return points;
    }

    private static List<TracePoint> ReadPoints(byte[] stored, long startUtc)
    {
        using var raw = new MemoryStream();
        using (var zip = new GZipStream(new MemoryStream(stored), CompressionMode.Decompress)) zip.CopyTo(raw);
        raw.Position = 0;
        using var r = new BinaryReader(raw);
        var points = new List<TracePoint>((int)(raw.Length / 22));
        while (raw.Position < raw.Length)
            points.Add(new TracePoint(startUtc + (double)r.ReadSingle(), r.ReadInt32() / 1e6, r.ReadInt32() / 1e6,
                Number(r.ReadInt16()), Number(r.ReadInt16()), Number(r.ReadInt16()) / 10.0, Number(r.ReadInt16()) / 10.0,
                Number(r.ReadInt16())));
        return points;
    }

    private static short Short(double? value)
        => value is { } v ? (short)Math.Clamp(Math.Round(v), short.MinValue + 1, short.MaxValue) : None;

    private static int? Number(short value) => value == None ? null : value;

    /// <summary>
    /// The points needed to draw the line within <paramref name="toleranceM"/> metres (Douglas-Peucker).
    /// </summary>
    public static List<TracePoint> Simplify(IReadOnlyList<TracePoint> points, double toleranceM)
    {
        if (points.Count < 3) return [.. points];

        var mPerLon = 111_320 * Math.Cos(points[0].Lat * Math.PI / 180);
        var xy   = points.Select(p => (X: p.Lon * mPerLon, Y: p.Lat * 111_320)).ToArray();
        var keep = new bool[points.Count];
        keep[0] = keep[^1] = true;

        var parts = new Stack<(int From, int To)>([(0, points.Count - 1)]);
        while (parts.TryPop(out var part))
        {
            var (worst, at) = (toleranceM, -1);
            for (var i = part.From + 1; i < part.To; i++)
                if (Distance(xy[i], xy[part.From], xy[part.To]) is var d && d > worst) (worst, at) = (d, i);
            if (at < 0) continue;
            keep[at] = true;
            parts.Push((part.From, at));
            parts.Push((at, part.To));
        }
        return points.Where((_, i) => keep[i]).ToList();
    }

    private static double Distance((double X, double Y) p, (double X, double Y) a, (double X, double Y) b)
    {
        double dx = b.X - a.X, dy = b.Y - a.Y, length2 = dx * dx + dy * dy;
        var along = length2 == 0 ? 0 : Math.Clamp(((p.X - a.X) * dx + (p.Y - a.Y) * dy) / length2, 0, 1);
        return Math.Sqrt(Math.Pow(p.X - a.X - along * dx, 2) + Math.Pow(p.Y - a.Y - along * dy, 2));
    }
}

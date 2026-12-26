namespace Noise2Quite.Api.Corridors;

/// <summary>A published route as a line on a flat map around the airport: nautical miles east and north of a reference point.</summary>
public sealed class RouteLine
{
    public const double NmPerDegree = 60.0405, FeetPerNm = 6076.12;

    private readonly (double X, double Y)[] _points;
    private readonly double[] _along;

    public double LengthNm => _along[^1];
    public IReadOnlyList<(double X, double Y)> Points => _points;
    /// <summary>Distance from the start of each point of the line: where it may turn.</summary>
    public IReadOnlyList<double> Alongs => _along;

    /// <param name="turnRadiusNm">Aircraft do not fly the corner of a route: each one is rounded within this distance of its point.</param>
    /// <param name="flyOverRadiusNm">
    /// Radius of the turn after a point that is flown over, 0 for none. A turn sharper than <paramref name="flyOverFromDeg"/> cannot be
    /// started before its point: the aircraft passes over it, turns on a circle until it faces the next point, and flies straight to it.
    /// </param>
    public RouteLine(IReadOnlyList<(double Lat, double Lon)> path, (double Lat, double Lon) reference, double turnRadiusNm,
        double flyOverRadiusNm = 0, double flyOverFromDeg = 120)
    {
        var corners = path.Select(p => Flat(p.Lat, p.Lon, reference)).ToList();
        var points  = new List<(double X, double Y)>();
        for (var i = 0; i < corners.Count; i++)
        {
            var b = corners[i];
            if (i == 0 || i == corners.Count - 1 || turnRadiusNm <= 0) { points.Add(b); continue; }
            var (a, c) = (corners[i - 1], corners[i + 1]);
            double da = Distance(a, b), dc = Distance(c, b), cut = Math.Min(turnRadiusNm, Math.Min(da, dc) / 2);
            if (cut <= 1e-6) { points.Add(b); continue; }
            if (flyOverRadiusNm > 0 && FlownOver(a, b, c, flyOverRadiusNm, flyOverFromDeg) is { } turn) { points.AddRange(turn); continue; }
            var from = (X: b.X + (a.X - b.X) / da * cut, Y: b.Y + (a.Y - b.Y) / da * cut);
            var to   = (X: b.X + (c.X - b.X) / dc * cut, Y: b.Y + (c.Y - b.Y) / dc * cut);
            for (var k = 0; k <= 8; k++)
            {
                double t = k / 8.0, u = 1 - t;
                points.Add((u * u * from.X + 2 * u * t * b.X + t * t * to.X, u * u * from.Y + 2 * u * t * b.Y + t * t * to.Y));
            }
        }
        _points = points.Where((p, i) => i == 0 || Distance(p, points[i - 1]) > 1e-9).ToArray();
        _along  = new double[_points.Length];
        for (var i = 1; i < _points.Length; i++) _along[i] = _along[i - 1] + Distance(_points[i], _points[i - 1]);
    }

    /// <summary>The turn after a point that is flown over: the point, then the circle up to where the next point is straight ahead. Null when the turn is not that sharp.</summary>
    private static List<(double X, double Y)>? FlownOver((double X, double Y) a, (double X, double Y) b, (double X, double Y) c, double radius, double fromDeg)
    {
        double inLength = Distance(a, b), dx = (b.X - a.X) / inLength, dy = (b.Y - a.Y) / inLength;
        double cross = dx * (c.Y - b.Y) - dy * (c.X - b.X), dot = dx * (c.X - b.X) + dy * (c.Y - b.Y);
        if (Math.Abs(Math.Atan2(cross, dot)) * 180 / Math.PI < fromDeg) return null;
        var side   = cross >= 0 ? 1 : -1;                                   // + to the left
        var centre = (X: b.X - dy * radius * side, Y: b.Y + dx * radius * side);
        var far    = Distance(centre, c);
        if (far <= radius * 1.05) return null;
        var start = Math.Atan2(b.Y - centre.Y, b.X - centre.X);
        var end   = Math.Atan2(c.Y - centre.Y, c.X - centre.X) - side * Math.Acos(radius / far);
        var sweep = ((end - start) * side % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
        var steps = Math.Max(2, (int)Math.Ceiling(sweep / (8 * Math.PI / 180)));
        var turn  = new List<(double X, double Y)>();
        for (var k = 0; k <= steps; k++)
        {
            var angle = start + side * sweep * k / steps;
            turn.Add((centre.X + radius * Math.Cos(angle), centre.Y + radius * Math.Sin(angle)));
        }
        return turn;
    }

    /// <summary>The point of the route at this distance from its start, with the direction of the route there (unit vector).</summary>
    public ((double X, double Y) Point, (double X, double Y) Direction) At(double alongNm)
    {
        var i = 1;
        while (i < _points.Length - 1 && _along[i] < alongNm) i++;
        var (a, b) = (_points[i - 1], _points[i]);
        double length = _along[i] - _along[i - 1], t = Math.Clamp((alongNm - _along[i - 1]) / length, 0, 1);
        return ((a.X + (b.X - a.X) * t, a.Y + (b.Y - a.Y) * t), ((b.X - a.X) / length, (b.Y - a.Y) / length));
    }

    /// <summary>Back from the flat map to latitude and longitude.</summary>
    public static (double Lat, double Lon) Place((double X, double Y) p, (double Lat, double Lon) reference)
        => (reference.Lat + p.Y / NmPerDegree, reference.Lon + p.X / (NmPerDegree * Math.Cos(reference.Lat * Math.PI / 180)));

    public static (double X, double Y) Flat(double lat, double lon, (double Lat, double Lon) reference)
        => ((lon - reference.Lon) * NmPerDegree * Math.Cos(reference.Lat * Math.PI / 180), (lat - reference.Lat) * NmPerDegree);

    private static double Distance((double X, double Y) a, (double X, double Y) b) => Math.Sqrt(Math.Pow(a.X - b.X, 2) + Math.Pow(a.Y - b.Y, 2));

    /// <summary>
    /// The nearest point of the route, not before <paramref name="fromNm"/>: an aircraft does not fly back along its route.
    /// </summary>
    /// <returns>
    /// AlongNm: distance from the start of the route. OffsetNm: to the right (+) or to the left (−) of the direction of the route.
    /// Beyond: −1 when the position is abeam a point before the start, +1 after the end, where there is no route to compare with.
    /// </returns>
    public (double AlongNm, double OffsetNm, int Beyond) Project((double X, double Y) p, double fromNm = 0)
    {
        var (best, along, offset, beyond) = (double.MaxValue, fromNm, 0.0, 0);
        for (var i = 1; i < _points.Length; i++)
        {
            if (_along[i] < fromNm) continue;
            var (a, b) = (_points[i - 1], _points[i]);
            double vx = b.X - a.X, vy = b.Y - a.Y, length = _along[i] - _along[i - 1];
            var raw = ((p.X - a.X) * vx + (p.Y - a.Y) * vy) / (length * length);
            var t   = Math.Clamp(raw, Math.Clamp((fromNm - _along[i - 1]) / length, 0, 1), 1);
            var distance = Distance(p, (a.X + vx * t, a.Y + vy * t));
            if (distance >= best) continue;
            best   = distance;
            along  = _along[i - 1] + length * t;
            // The distance to the nearest point of the route, not to the straight line of this stretch carried on: in a turn they differ,
            // and the corridor that is judged must be the one that is drawn.
            offset = ((p.X - a.X) * vy - (p.Y - a.Y) * vx >= 0 ? 1 : -1) * distance;
            beyond = i == 1 && raw < 0 ? -1 : i == _points.Length - 1 && raw > 1 ? 1 : 0;
        }
        return (along, offset, beyond);
    }
}

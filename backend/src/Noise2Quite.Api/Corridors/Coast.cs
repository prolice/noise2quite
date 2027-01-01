using System.Text.Json;

namespace Noise2Quite.Api.Corridors;

/// <summary>
/// The land around an airport, from the coastline of OpenStreetMap. There, a coastline is drawn with the land on its left: cut by a box,
/// each piece is closed along the sides of the box, counterclockwise, up to the next piece that comes in.
/// </summary>
public static class Coast
{
    /// <summary>Recorded tracks end 40 km from the airport.</summary>
    public const double HalfSideKm = 50;
    /// <summary>A smaller island is not a return over land, unless the airport is on it.</summary>
    public const double SmallestIslandKm2 = 100;
    private const double ToleranceKm = 0.1, KmPerDegree = 111.195;

    /// <summary>South, west, north, east.</summary>
    public static double[] BoxAround(double lat, double lon)
    {
        var (north, east) = (HalfSideKm / KmPerDegree, HalfSideKm / KmPerDegree / Math.Cos(lat * Math.PI / 180));
        return [Math.Round(lat - north, 4), Math.Round(lon - east, 4), Math.Round(lat + north, 4), Math.Round(lon + east, 4)];
    }

    /// <summary>The ways of an answer of Overpass ("out skel geom").</summary>
    public static List<(long[] Nodes, (double Lat, double Lon)[] Points)> Ways(string answer)
    {
        using var json = JsonDocument.Parse(answer);
        return json.RootElement.GetProperty("elements").EnumerateArray().Where(e => e.GetProperty("type").GetString() == "way")
            .Select(e => (e.GetProperty("nodes").EnumerateArray().Select(n => n.GetInt64()).ToArray(),
                          e.GetProperty("geometry").EnumerateArray().Select(p => (p.GetProperty("lat").GetDouble(), p.GetProperty("lon").GetDouble())).ToArray()))
            .Where(w => w.Item1.Length > 1 && w.Item1.Length == w.Item2.Length).ToList();
    }

    /// <summary>Outlines of the land in the box. Null when the coastline has a hole in it, or when the airport would be in the water.</summary>
    public static double[][][]? Land(IReadOnlyList<(long[] Nodes, (double Lat, double Lon)[] Points)> ways, double[] box, (double Lat, double Lon) airport)
    {
        var (south, west, north, east) = (box[0], box[1], box[2], box[3]);
        bool Inside((double Lat, double Lon) p) => p.Lat > south && p.Lat < north && p.Lon > west && p.Lon < east;

        var pieces = new List<List<(double Lat, double Lon)>>();
        var rings  = new List<List<(double Lat, double Lon)>>();
        foreach (var (chain, closed) in Joined(ways))
        {
            var line = chain;
            if (closed)
            {
                var outside = line.FindIndex(p => !Inside(p));
                if (outside < 0) { rings.Add(line); continue; }
                line = [.. line.Skip(outside), .. line.Skip(1).Take(outside)];     // starts and ends outside
            }
            else if (Inside(line[0]) || Inside(line[^1])) return null;
            List<(double, double)>? piece = null;
            for (var i = 1; i < line.Count; i++)
            {
                if (Cut(line[i - 1], line[i], box) is not { } cut) continue;
                piece ??= [cut.From];
                piece.Add(cut.To);
                if (Inside(line[i])) continue;
                pieces.Add(piece);
                piece = null;
            }
        }

        // Along the sides of the box, counterclockwise from its south-west corner: 0 to 4.
        double Along((double Lat, double Lon) p)
        {
            var (x, y) = ((p.Lon - west) / (east - west), (p.Lat - south) / (north - south));
            (double Away, double At)[] sides = [(Math.Abs(y), x), (Math.Abs(1 - x), 1 + y), (Math.Abs(1 - y), 3 - x), (Math.Abs(x), 4 - y)];
            return sides.MinBy(s => s.Away).At % 4;
        }
        (double, double)[] corners = [(south, west), (south, east), (north, east), (north, west)];
        var left = pieces.Select(p => (Points: p, In: Along(p[0]), Out: Along(p[^1]))).ToList();
        var land = new List<List<(double Lat, double Lon)>>();
        while (left.Count > 0)
        {
            var first = left[0];
            left.RemoveAt(0);
            var (outline, at) = (Simple(first.Points), first.Out);
            while (true)
            {
                double Ahead(double to) => (to - at + 4) % 4;
                var next = left.Count == 0 ? -1 : Enumerable.Range(0, left.Count).MinBy(i => Ahead(left[i].In));
                var home = next < 0 || Ahead(first.In) <= Ahead(left[next].In);
                var goal = Ahead(home ? first.In : left[next].In);
                for (var corner = Math.Floor(at) + 1; corner - at < goal; corner++) outline.Add(corners[(int)corner % 4]);
                if (home) break;
                outline.AddRange(Simple(left[next].Points));
                at = left[next].Out;
                left.RemoveAt(next);
            }
            land.Add(outline);
        }
        foreach (var ring in rings)
            if (Math.Abs(Km2(ring)) >= SmallestIslandKm2 || LandReturnRule.Inside(Plain(ring), airport.Lat, airport.Lon))
            {
                // Its two halves: a line that ends where it starts has no direction to be simplified along.
                var far = ring.Select((p, i) => (Away: Math.Abs(p.Lat - ring[0].Lat) + Math.Abs(p.Lon - ring[0].Lon), i)).Max().i;
                land.Add([.. Simple(ring[..(far + 1)]), .. Simple(ring[far..]).Skip(1)]);
            }

        var answer = land.Select(Plain).Where(r => r.Length > 2).ToArray();
        return answer.Count(r => LandReturnRule.Inside(r, airport.Lat, airport.Lon)) % 2 == 1 ? answer : null;
    }

    private static double[][] Plain(List<(double Lat, double Lon)> line) => line.Select(p => new[] { Math.Round(p.Lat, 5), Math.Round(p.Lon, 5) }).ToArray();

    /// <summary>Ways put end to end, in their direction.</summary>
    private static IEnumerable<(List<(double Lat, double Lon)> Points, bool Closed)> Joined(IReadOnlyList<(long[] Nodes, (double Lat, double Lon)[] Points)> ways)
    {
        var from = new Dictionary<long, int>();
        for (var i = 0; i < ways.Count; i++) from.TryAdd(ways[i].Nodes[0], i);
        var follows = ways.Select(w => w.Nodes[^1]).ToHashSet();
        var used = new bool[ways.Count];
        // Those that follow no other come first: what is left afterwards turns in rings.
        foreach (var start in Enumerable.Range(0, ways.Count).OrderBy(i => follows.Contains(ways[i].Nodes[0])))
        {
            if (used[start]) continue;
            used[start] = true;
            var (points, end) = (ways[start].Points.ToList(), ways[start].Nodes[^1]);
            while (end != ways[start].Nodes[0] && from.TryGetValue(end, out var next) && !used[next])
            {
                used[next] = true;
                points.AddRange(ways[next].Points.Skip(1));
                end = ways[next].Nodes[^1];
            }
            yield return (points, end == ways[start].Nodes[0]);
        }
    }

    /// <summary>The part of a straight line that is in the box; null when it stays out.</summary>
    private static ((double Lat, double Lon) From, (double Lat, double Lon) To)? Cut((double Lat, double Lon) a, (double Lat, double Lon) b, double[] box)
    {
        double enter = 0, leave = 1, dy = b.Lat - a.Lat, dx = b.Lon - a.Lon;
        foreach (var (p, q) in new[] { (-dy, a.Lat - box[0]), (-dx, a.Lon - box[1]), (dy, box[2] - a.Lat), (dx, box[3] - a.Lon) })
        {
            if (p == 0) { if (q <= 0) return null; continue; }
            if (p < 0) enter = Math.Max(enter, q / p); else leave = Math.Min(leave, q / p);
        }
        return enter < leave ? ((a.Lat + dy * enter, a.Lon + dx * enter), (a.Lat + dy * leave, a.Lon + dx * leave)) : null;
    }

    private static double Km2(List<(double Lat, double Lon)> ring)
    {
        double sum = 0, perLon = KmPerDegree * Math.Cos(ring[0].Lat * Math.PI / 180);
        for (var i = 0; i < ring.Count; i++)
        {
            var (a, b) = (ring[i], ring[(i + 1) % ring.Count]);
            sum += ((a.Lon - ring[0].Lon) * (b.Lat - ring[0].Lat) - (b.Lon - ring[0].Lon) * (a.Lat - ring[0].Lat)) * perLon * KmPerDegree;
        }
        return sum / 2;
    }

    /// <summary>Fewer points, none further than <see cref="ToleranceKm"/> from what was drawn.</summary>
    private static List<(double Lat, double Lon)> Simple(List<(double Lat, double Lon)> line)
    {
        var perLon = KmPerDegree * Math.Cos(line[0].Lat * Math.PI / 180);
        var flat   = line.Select(p => (X: p.Lon * perLon, Y: p.Lat * KmPerDegree)).ToArray();
        var kept   = new bool[line.Count];
        kept[0] = kept[^1] = true;
        var spans = new Stack<(int From, int To)>([(0, line.Count - 1)]);
        while (spans.TryPop(out var span))
        {
            var (a, b)   = (flat[span.From], flat[span.To]);
            var (dx, dy) = (b.X - a.X, b.Y - a.Y);
            var length   = dx * dx + dy * dy;
            var (worst, at) = (ToleranceKm, -1);
            for (var i = span.From + 1; i < span.To; i++)
            {
                var (x, y) = (flat[i].X - a.X, flat[i].Y - a.Y);
                var t = length > 0 ? Math.Clamp((x * dx + y * dy) / length, 0, 1) : 0;
                var away = Math.Sqrt((x - t * dx) * (x - t * dx) + (y - t * dy) * (y - t * dy));
                if (away > worst) (worst, at) = (away, i);
            }
            if (at < 0) continue;
            kept[at] = true;
            spans.Push((span.From, at));
            spans.Push((at, span.To));
        }
        return line.Where((_, i) => kept[i]).ToList();
    }
}

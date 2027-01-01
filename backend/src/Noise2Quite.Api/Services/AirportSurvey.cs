using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Noise2Quite.Api.Common;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <param name="Map">What <see cref="GroundMap"/> reads.</param>
public sealed record Survey(string Map, IReadOnlyList<AirportRunway> Runways, int Taxiways, int Stands);

/// <summary>
/// Runways, taxiways and stands of an airport, read in OpenStreetMap (contributors, ODbL 1.0) when an administrator asks.
/// The same rules as scripts/update-airport-ground.py, which made the file of Charleroi.
/// </summary>
public sealed class AirportSurvey(IHttpClientFactory http, ILogger<AirportSurvey> log)
{
    public const string Source = "OpenStreetMap contributors, ODbL 1.0";
    private const string Address = "https://overpass-api.de/api/interpreter";
    private const double HalfSideKm = 4;
    /// <summary>A stand this close to a terminal is for airliners. One further than the second from a taxiway is left out.</summary>
    private const double TerminalM = 700, StandM = 150;
    private const double ShortestM = 200;
    private const int MaxBytes = 8_000_000, MaxCoastBytes = 24_000_000;
    public const string CoastClient = "Coast";

    /// <summary>Null when the service does not answer.</summary>
    public Task<string?> AskAsync(double lat, double lon, CancellationToken ct)
    {
        var (north, east) = (HalfSideKm / 111.2, HalfSideKm / 111.2 / Math.Cos(lat * Math.PI / 180));
        var box   = FormattableString.Invariant($"{lat - north:F4},{lon - east:F4},{lat + north:F4},{lon + east:F4}");
        var query = $"[out:json][timeout:25];(way[\"aeroway\"~\"^(runway|taxiway|taxilane|terminal)$\"]({box});node[\"aeroway\"=\"parking_position\"]({box}););out body;>;out skel qt;";
        return QueryAsync(nameof(AirportSurvey), query, MaxBytes, ct);
    }

    /// <summary>The coastline that crosses a box (south, west, north, east), for <see cref="Corridors.Coast"/>. Null when the service does not answer.</summary>
    public Task<string?> AskCoastAsync(double[] box, CancellationToken ct)
        => QueryAsync(CoastClient, FormattableString.Invariant($"[out:json][timeout:25];way[\"natural\"=\"coastline\"]({box[0]},{box[1]},{box[2]},{box[3]});out skel geom;"), MaxCoastBytes, ct);

    private async Task<string?> QueryAsync(string name, string query, int maxBytes, CancellationToken ct)
    {
        try
        {
            using var client = http.CreateClient(name);
            client.MaxResponseContentBufferSize = maxBytes;
            using var answer = await client.PostAsync(Address, new FormUrlEncodedContent([new("data", query)]), ct);
            if (answer.IsSuccessStatusCode) return await answer.Content.ReadAsStringAsync(ct);
            log.LogWarning("[Survey] OpenStreetMap answered {Status}", (int)answer.StatusCode);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested) { log.LogWarning("[Survey] {Reason}", ex.Message); }
        return null;
    }

    /// <summary>Null when there is no runway.</summary>
    public static Survey? Read(string answer, double lat, double lon)
    {
        using var json = JsonDocument.Parse(answer);
        var points = new Dictionary<long, (double Lat, double Lon)>();
        var ways   = new Dictionary<long, (string Kind, string Ref, double? Width, List<long> Nodes)>();
        var stands = new Dictionary<long, string>();
        // An element can come twice: with its tags, and as a corner of a way.
        foreach (var e in json.RootElement.GetProperty("elements").EnumerateArray())
        {
            var id   = e.GetProperty("id").GetInt64();
            var tags = e.TryGetProperty("tags", out var t) ? t : default;
            string? Tag(string name) => tags.ValueKind == JsonValueKind.Object && tags.TryGetProperty(name, out var v) ? v.GetString() : null;
            if (e.GetProperty("type").GetString() == "node")
            {
                points[id] = (e.GetProperty("lat").GetDouble(), e.GetProperty("lon").GetDouble());
                if (Tag("aeroway") == "parking_position") stands[id] = Tag("ref") ?? "";
            }
            else if (Tag("aeroway") is { } kind && e.TryGetProperty("nodes", out var corners))
                ways[id] = (kind, Tag("ref") ?? "", double.TryParse(Tag("width"), NumberStyles.Float, CultureInfo.InvariantCulture, out var w) ? w : null,
                    corners.EnumerateArray().Select(c => c.GetInt64()).ToList());
        }
        foreach (var w in ways.Values) w.Nodes.RemoveAll(n => !points.ContainsKey(n));

        var perLon = Metres * Math.Cos(lat * Math.PI / 180);
        (double X, double Y) At((double Lat, double Lon) p) => ((p.Lon - lon) * perLon, (p.Lat - lat) * Metres);

        // One runway can be drawn in several pieces: its ends are the two places furthest apart.
        var runways = new List<AirportRunway>();
        foreach (var pieces in Whole(ways.Where(w => w.Value.Kind == "runway" && w.Value.Nodes.Count > 1).Select(w => (w.Key, w.Value.Ref, w.Value.Width, w.Value.Nodes)).ToList()))
        {
            var corners = pieces.SelectMany(p => p.Nodes).Distinct().Select(n => points[n]).ToList();
            var (a, b)  = (from p in corners from q in corners select (p, q)).MaxBy(x => GroundMap.Distance(At(x.p), At(x.q)));
            if (GroundMap.Distance(At(a), At(b)) is var length && length < ShortestM) continue;
            runways.Add(Named(pieces[0].Ref, a, b, Math.Round(length), pieces.Max(p => p.Width), Bearing(At(a), At(b))));
        }
        if (runways.Count == 0) return null;

        var (nodes, index, edges) = (new List<(double Lat, double Lon)>(), new Dictionary<string, int>(), new List<(int A, int B, bool Runway)>());
        int Node(string key, (double Lat, double Lon) place)
        {
            if (index.TryGetValue(key, out var known)) return known;
            nodes.Add((Math.Round(place.Lat, 6), Math.Round(place.Lon, 6)));
            return index[key] = nodes.Count - 1;
        }
        foreach (var (kind, _, _, corners) in ways.Values.Where(w => w.Kind != "terminal"))
            foreach (var (a, b) in corners.Zip(corners.Skip(1))) edges.Add((Node($"{a}", points[a]), Node($"{b}", points[b]), kind == "runway"));
        var taxiways  = ways.Values.Count(w => w.Kind is "taxiway" or "taxilane");
        var terminals = ways.Values.Where(w => w.Kind == "terminal").SelectMany(w => w.Nodes).Select(n => At(points[n])).ToList();

        var parking = new JsonArray();
        foreach (var (key, name) in stands.OrderBy(s => s.Value, StringComparer.Ordinal).ThenBy(s => s.Key))
        {
            var here = At(points[key]);
            var best = (Away: double.MaxValue, Edge: -1, T: 0.0);
            for (var i = 0; i < edges.Count; i++)      // the closest place of a taxiway
            {
                if (edges[i].Runway) continue;
                var (p, q) = (At(nodes[edges[i].A]), At(nodes[edges[i].B]));
                var (dx, dy) = (q.X - p.X, q.Y - p.Y);
                var length = dx * dx + dy * dy;
                var t    = length > 0 ? Math.Clamp(((here.X - p.X) * dx + (here.Y - p.Y) * dy) / length, 0, 1) : 0;
                var away = GroundMap.Distance(here, (p.X + t * dx, p.Y + t * dy));
                if (away < best.Away) best = (away, i, t);
            }
            if (best.Edge < 0 || best.Away > StandM) continue;
            var (a, b, _) = edges[best.Edge];
            var join = best.T < 0.02 ? a : best.T > 0.98 ? b
                : Node($"join{key}", (nodes[a].Lat + best.T * (nodes[b].Lat - nodes[a].Lat), nodes[a].Lon + best.T * (nodes[b].Lon - nodes[a].Lon)));
            if (join != a && join != b) { edges[best.Edge] = (a, join, false); edges.Add((join, b, false)); }
            var stand = Node($"stand{key}", points[key]);
            if (stand != join) edges.Add((join, stand, false));
            parking.Add(new JsonObject { ["name"] = name, ["node"] = stand, ["terminal"] = terminals.Any(x => GroundMap.Distance(here, x) < TerminalM) });
        }

        static JsonArray Pair(double a, double b) => new(a, b);
        var map = new JsonObject
        {
            ["source"]  = Source,
            ["runways"] = new JsonArray(runways.Select(r => (JsonNode)new JsonObject
                { ["name"] = r.Id, ["from"] = Pair(r.Ends[0].Lat, r.Ends[0].Lon), ["to"] = Pair(r.Ends[1].Lat, r.Ends[1].Lon) }).ToArray()),
            ["nodes"]   = new JsonArray(nodes.Select(n => (JsonNode)Pair(n.Lat, n.Lon)).ToArray()),
            ["edges"]   = new JsonArray(edges.Select(e => (JsonNode)new JsonArray(e.A, e.B, e.Runway ? 1 : 0)).ToArray()),
            ["stands"]  = parking,
        };
        return new Survey(map.ToJsonString(), runways.OrderByDescending(r => r.LengthM).Take(12).ToList(), taxiways, parking.Count);
    }

    /// <summary>
    /// The pieces of each runway. The part before a displaced threshold is drawn apart, without a name, from the end of the
    /// runway it belongs to. When some runways have a name, what is left without one is something else, such as a helicopter strip.
    /// </summary>
    private static List<List<(long Id, string Ref, double? Width, List<long> Nodes)>> Whole(List<(long Id, string Ref, double? Width, List<long> Nodes)> drawn)
    {
        var named = drawn.Where(w => w.Ref.Length > 0).GroupBy(w => w.Ref).Select(g => g.ToList()).ToList();
        if (named.Count == 0) return drawn.Select(w => new List<(long, string, double?, List<long>)> { w }).ToList();
        var left = drawn.Where(w => w.Ref.Length == 0).ToList();
        for (var again = true; again;)
        {
            again = false;
            foreach (var piece in left.ToList())
                if (named.Find(r => r.Any(p => p.Nodes[0] == piece.Nodes[0] || p.Nodes[0] == piece.Nodes[^1] || p.Nodes[^1] == piece.Nodes[0] || p.Nodes[^1] == piece.Nodes[^1])) is { } runway)
                    { runway.Add(piece); left.Remove(piece); again = true; }
        }
        return named;
    }

    private const double Metres = Geo.EarthRadius_m * Math.PI / 180;
    private static double Bearing((double X, double Y) a, (double X, double Y) b) => (Math.Atan2(b.X - a.X, b.Y - a.Y) * 180 / Math.PI + 360) % 360;

    /// <summary>The first name is that of the direction from the first end to the second one. Without a name on the map, it comes from the bearing.</summary>
    private static AirportRunway Named(string name, (double Lat, double Lon) a, (double Lat, double Lon) b, double length, double? width, double bearing)
    {
        static int Number(double degrees) => ((int)Math.Round(degrees / 10) + 35) % 36 + 1;
        var parts = name.Split('/');
        if (parts.Length != 2 || parts.Any(p => p.Length is < 1 or > 3 || !int.TryParse(p.TrimEnd('L', 'C', 'R'), NumberStyles.None, CultureInfo.InvariantCulture, out var n) || n is < 1 or > 36))
            parts = [$"{Number(bearing):00}", $"{Number(bearing + 180):00}"];
        // The number follows magnetic north, a few degrees away: only which half it is matters here.
        var asked = int.Parse(parts[0].TrimEnd('L', 'C', 'R'), CultureInfo.InvariantCulture) * 10;
        if (Math.Abs((bearing - asked + 540) % 360 - 180) > 90) (a, b, bearing) = (b, a, (bearing + 180) % 360);
        RunwayEnd End(string id, (double Lat, double Lon) p, double towards) => new(id, Math.Round(p.Lat, 6), Math.Round(p.Lon, 6), Math.Round(towards, 2));
        return new AirportRunway($"{parts[0]}/{parts[1]}", length, width is >= 5 and <= 200 ? width : null, [End(parts[0], a, bearing), End(parts[1], b, (bearing + 180) % 360)]);
    }
}

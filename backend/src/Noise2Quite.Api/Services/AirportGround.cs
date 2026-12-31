using System.Collections.Concurrent;
using System.Text.Json;
using Noise2Quite.Api.Common;

namespace Noise2Quite.Api.Services;

/// <param name="Along">Unit vector (east, north) from the start to the other end.</param>
/// <param name="Name">Of the direction in which it is used: "06". Empty when the file does not say.</param>
public sealed record Runway((double X, double Y) Start, (double X, double Y) Along, double Length, string Name = "", string Other = "")
{
    /// <summary>The same runway used the other way.</summary>
    public Runway Reversed => new(At(Length), (-Along.X, -Along.Y), Length, Other, Name);
    /// <summary>Degrees from true north.</summary>
    public double Bearing => (Math.Atan2(Along.X, Along.Y) * 180 / Math.PI + 360) % 360;
    public (double X, double Y) At(double metres) => (Start.X + Along.X * metres, Start.Y + Along.Y * metres);
    public double DistanceOf((double X, double Y) p) => (p.X - Start.X) * Along.X + (p.Y - Start.Y) * Along.Y;
    /// <summary>Metres from its axis, on either side.</summary>
    public double AsideOf((double X, double Y) p) => Math.Abs((p.X - Start.X) * Along.Y - (p.Y - Start.Y) * Along.X);
}

/// <summary>Runways, taxiways and stands of one airport, in metres east and north of its first node.</summary>
public sealed class GroundMap
{
    /// <summary>A taxi route follows the runway only when there is no other way.</summary>
    private const double RunwayDetour = 5;

    private readonly (double X, double Y)[] _nodes;
    private readonly List<(int To, double Cost)>[] _ways;
    private readonly double _lat0, _lon0, _perLon;

    public IReadOnlyList<Runway> Runways { get; }
    /// <summary>Nodes where a taxiway leaves a runway.</summary>
    public IReadOnlyList<int> Exits { get; }
    private readonly int[] _terminal, _others;
    public int StandCount => _terminal.Length + _others.Length;

    public GroundMap(JsonElement file)
    {
        var nodes = file.GetProperty("nodes").EnumerateArray().Select(Place).ToList();
        (_lat0, _lon0) = nodes[0];
        _perLon  = Metres * Math.Cos(_lat0 * Math.PI / 180);
        _nodes   = nodes.Select(n => ToMetres(n.Lat, n.Lon)).ToArray();
        _ways    = nodes.Select(_ => new List<(int, double)>()).ToArray();
        var (onRunway, onTaxiway) = (new HashSet<int>(), new HashSet<int>());
        foreach (var e in file.GetProperty("edges").EnumerateArray())
        {
            var (a, b, runway) = (e[0].GetInt32(), e[1].GetInt32(), e[2].GetInt32() == 1);
            var cost = Distance(_nodes[a], _nodes[b]) * (runway ? RunwayDetour : 1);
            _ways[a].Add((b, cost));
            _ways[b].Add((a, cost));
            (runway ? onRunway : onTaxiway).UnionWith([a, b]);
        }
        Exits   = onRunway.Intersect(onTaxiway).ToList();
        Runways = file.GetProperty("runways").EnumerateArray().Select(r =>
        {
            var (from, to) = (Place(r.GetProperty("from")), Place(r.GetProperty("to")));
            var (a, b)     = (ToMetres(from.Lat, from.Lon), ToMetres(to.Lat, to.Lon));
            var length     = Distance(a, b);
            var names      = r.TryGetProperty("name", out var n) ? (n.GetString() ?? "").Split('/') : [];
            return new Runway(a, ((b.X - a.X) / length, (b.Y - a.Y) / length), length, names.Length == 2 ? names[0] : "", names.Length == 2 ? names[1] : "");
        }).ToList();
        var stands = file.GetProperty("stands").EnumerateArray()
            .ToLookup(s => s.GetProperty("terminal").GetBoolean(), s => s.GetProperty("node").GetInt32());
        (_terminal, _others) = (stands[true].ToArray(), stands[false].ToArray());

        static (double Lat, double Lon) Place(JsonElement e) => (e[0].GetDouble(), e[1].GetDouble());
    }

    private const double Metres = Geo.EarthRadius_m * Math.PI / 180;
    public (double X, double Y) ToMetres(double lat, double lon) => ((lon - _lon0) * _perLon, (lat - _lat0) * Metres);
    public (double Lat, double Lon) ToDegrees((double X, double Y) p) => (_lat0 + p.Y / Metres, _lon0 + p.X / _perLon);
    public static double Distance((double X, double Y) a, (double X, double Y) b) => Math.Sqrt(Math.Pow(a.X - b.X, 2) + Math.Pow(a.Y - b.Y, 2));
    public (double X, double Y) this[int node] => _nodes[node];

    /// <summary>
    /// A stand for this aircraft, always the same one: which one it really used is not known.
    /// </summary>
    public int? StandOf(string icao24, bool airliner)
    {
        var (first, second) = airliner ? (_terminal, _others) : (_others, _terminal);
        var stands = first.Length > 0 ? first : second;
        if (stands.Length == 0) return null;
        var hash = 2166136261u;      // not GetHashCode, which changes at each start
        foreach (var c in icao24.ToLowerInvariant()) hash = (hash ^ c) * 16777619u;
        return stands[hash % (uint)stands.Length];
    }

    /// <summary>The shortest way by the taxiways, both ends included. Empty when there is none.</summary>
    public List<(double X, double Y)> Route(int from, int to)
    {
        var cost  = new Dictionary<int, double> { [from] = 0 };
        var back  = new Dictionary<int, int>();
        var queue = new PriorityQueue<int, double>([(from, 0)]);
        while (queue.TryDequeue(out var at, out var spent))
        {
            if (at == to) break;
            if (spent > cost[at]) continue;
            foreach (var (next, more) in _ways[at])
                if (spent + more < cost.GetValueOrDefault(next, double.MaxValue))
                {
                    cost[next] = spent + more;
                    back[next] = at;
                    queue.Enqueue(next, spent + more);
                }
        }
        if (!cost.ContainsKey(to)) return [];
        var route = new List<(double, double)> { _nodes[to] };
        for (var at = to; at != from; at = back[at]) route.Add(_nodes[back[at]]);
        route.Reverse();
        return route;
    }
}

/// <summary>The map read online by an administrator (<see cref="AirportSurvey"/>), else resources/ground/ICAO.json, made by scripts/update-airport-ground.py.</summary>
public sealed class AirportGround(ResourcePathResolver paths, Airports airports)
{
    private readonly ConcurrentDictionary<string, (string? Saved, GroundMap? Map)> _maps = new();

    /// <summary>Null for an airport without a map.</summary>
    public GroundMap? Of(string icao)
    {
        var saved = airports.GroundOf(icao);
        if (_maps.TryGetValue(icao, out var known) && ReferenceEquals(known.Saved, saved)) return known.Map;
        var map = Read(icao, saved);
        _maps[icao] = (saved, map);
        return map;
    }

    private GroundMap? Read(string icao, string? saved)
    {
        var file = paths.GroundFile(icao);
        if (saved is null && !File.Exists(file)) return null;
        using var json = JsonDocument.Parse(saved ?? File.ReadAllText(file));
        return new GroundMap(json.RootElement);
    }
}

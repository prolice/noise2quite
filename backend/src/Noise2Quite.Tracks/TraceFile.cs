using System.Text.Json;

namespace Noise2Quite.Tracks;

/// <summary>One aircraft over a day, as written by readsb. Points on the ground are left out.</summary>
public static class TraceFile
{
    /// <summary>Format: https://github.com/wiedehopf/readsb/blob/dev/README-json.md#trace-jsons</summary>
    public static AircraftTrace Read(string icao24, JsonElement root)
    {
        const int newLeg = 2;
        var start     = root.GetProperty("timestamp").GetDouble();
        var points    = new List<TracePoint>();
        var callsigns = new List<(double, string)>();
        foreach (var p in root.GetProperty("trace").EnumerateArray())
        {
            var utc = start + p[0].GetDouble();
            if (p[8].ValueKind == JsonValueKind.Object && p[8].TryGetProperty("flight", out var f)
                && f.GetString()?.Trim() is { Length: > 0 } callsign && (callsigns.Count == 0 || callsigns[^1].Item2 != callsign))
                callsigns.Add((utc, callsign));

            if (p[3].ValueKind == JsonValueKind.String) continue;   // on the ground
            points.Add(new TracePoint(utc, p[1].GetDouble(), p[2].GetDouble(),
                (int?)Number(p[3]), (int?)Number(p[10]), Number(p[4]), Number(p[5]), (int?)Number(p[7]),
                (p[6].GetInt32() & newLeg) != 0,
                p.GetArrayLength() > 12 ? (int?)Number(p[12]) : null, (int?)Detail(p[8], "tas"), Detail(p[8], "mach")));
        }
        return new AircraftTrace(icao24, Text("t"), Text("r"), points) { Callsigns = callsigns };

        static double? Number(JsonElement e) => e.ValueKind == JsonValueKind.Number ? e.GetDouble() : null;
        static double? Detail(JsonElement details, string name) => details.ValueKind == JsonValueKind.Object && details.TryGetProperty(name, out var e) ? Number(e) : null;
        string? Text(string name) => root.TryGetProperty(name, out var e) ? e.GetString() : null;
    }
}

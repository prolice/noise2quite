using System.IO.Compression;
using System.Text;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Usual route of each callsign, from the Virtual Radar Server standing data (public domain).
/// It is what the airline normally flies, not what this aircraft does today: check it with
/// <see cref="RouteCheck"/>. Updated with <c>scripts/update-routes.py</c>.
/// </summary>
public sealed class RouteTableService
{
    /// <summary>"CALLSIGN,ICAO-ICAO" lines in byte order. A dictionary would take ten times more memory.</summary>
    private readonly byte[] _lines;

    public RouteTableService(ResourcePathResolver resolver, ILogger<RouteTableService> log)
        : this(Load(resolver.RouteTable, log)) { }

    public RouteTableService(byte[] lines) => _lines = lines;

    private static byte[] Load(string path, ILogger log)
    {
        if (!File.Exists(path))
        {
            log.LogWarning("[Routes] {Path} not found: every route will be asked to OpenSky.", path);
            return [];
        }
        using var file   = new GZipStream(File.OpenRead(path), CompressionMode.Decompress);
        using var memory = new MemoryStream();
        file.CopyTo(memory);
        log.LogInformation("[Routes] Route table loaded ({Size:F1} MB).", memory.Length / 1e6);
        return memory.ToArray();
    }

    /// <summary>ICAO codes of the airports in flying order, stops included. Null when the callsign is unknown.</summary>
    public string[]? Find(string callsign)
    {
        var key = Encoding.ASCII.GetBytes(callsign.Trim().ToUpperInvariant() + ",");
        if (key.Length < 3) return null;

        int low = 0, high = _lines.Length;
        while (low < high)
        {
            var middle = (low + high) / 2;
            var start  = _lines.AsSpan(0, middle).LastIndexOf((byte)'\n') + 1;
            var length = _lines.AsSpan(start).IndexOf((byte)'\n');
            var end    = length < 0 ? _lines.Length : start + length;
            var line   = _lines.AsSpan(start, end - start);

            // Compare the callsigns alone: ',' sorts before every letter and digit.
            var order = line.StartsWith(key) ? 0 : line.SequenceCompareTo(key);
            if (order == 0) return Encoding.ASCII.GetString(line[key.Length..]).Split('-');
            if (order < 0) low = end + 1; else high = start;
        }
        return null;
    }
}

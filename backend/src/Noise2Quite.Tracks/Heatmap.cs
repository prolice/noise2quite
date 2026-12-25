using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;

namespace Noise2Quite.Tracks;

/// <summary>
/// Half an hour of positions of every aircraft, one snapshot after the other. Format:
/// https://github.com/wiedehopf/readsb/blob/dev/globe_index.c (struct heatEntry, 16 bytes).
/// </summary>
public static class Heatmap
{
    private const uint Snapshot = 0x0e7f7c9d;                    // followed by the time in milliseconds
    private const int  NotAPosition = 1 << 30;                   // from there on: a callsign
    private const int  Ground = -123, Unknown = -124;

    /// <summary>Calls back for each airborne position and each callsign; gives the time of every snapshot.</summary>
    public static async Task<List<DateTime>> ReadAsync(
        Stream file, Action<uint, TracePoint> onPosition, Action<uint, double, string> onCallsign, CancellationToken ct)
    {
        await using var data = new GZipStream(file, CompressionMode.Decompress);
        var times  = new List<DateTime>();
        var buffer = new byte[1 << 16];
        var utc    = 0.0;
        while (await data.ReadAtLeastAsync(buffer, buffer.Length, throwOnEndOfStream: false, ct) is var read && read > 0)
        {
            for (var e = buffer.AsSpan(0, read / 16 * 16); e.Length > 0; e = e[16..])
            {
                var address = BinaryPrimitives.ReadUInt32LittleEndian(e);
                var lat     = BinaryPrimitives.ReadInt32LittleEndian(e[4..]);
                var lon     = BinaryPrimitives.ReadInt32LittleEndian(e[8..]);
                var level   = BinaryPrimitives.ReadInt16LittleEndian(e[12..]);
                if (address == Snapshot)
                {
                    var ms = ((long)(uint)lat << 32) | (uint)lon;
                    utc = ms / 1000.0;
                    times.Add(DateTime.UnixEpoch.AddMilliseconds(ms));
                }
                // The bits above the address say how it was received; the first one, that it is not a real address.
                else if ((address & 0x1000000) != 0) continue;
                else if (lat >= NotAPosition)
                {
                    if (Encoding.ASCII.GetString(e.Slice(8, 8)).Trim('\0', ' ') is { Length: > 0 } callsign) onCallsign(address & 0xffffff, utc, callsign);
                }
                else if (level is not (Ground or Unknown))
                {
                    var speed = BinaryPrimitives.ReadInt16LittleEndian(e[14..]);          // tenths of a knot
                    onPosition(address & 0xffffff, new TracePoint(utc, lat / 1e6, lon / 1e6, level * 25, null, speed > 0 ? speed / 10.0 : null, null, null));
                }
            }
        }
        return times;
    }
}

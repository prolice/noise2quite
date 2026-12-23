using System.Buffers.Binary;
using System.IO.Compression;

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

    /// <summary>Calls back for each airborne position; gives the time of every snapshot.</summary>
    public static async Task<List<DateTime>> ReadAsync(
        Stream file, Action<uint, double, double, int> onPosition, CancellationToken ct)
    {
        await using var data = new GZipStream(file, CompressionMode.Decompress);
        var times  = new List<DateTime>();
        var buffer = new byte[1 << 16];
        while (await data.ReadAtLeastAsync(buffer, buffer.Length, throwOnEndOfStream: false, ct) is var read && read > 0)
        {
            for (var e = buffer.AsSpan(0, read / 16 * 16); e.Length > 0; e = e[16..])
            {
                var address = BinaryPrimitives.ReadUInt32LittleEndian(e);
                var lat     = BinaryPrimitives.ReadInt32LittleEndian(e[4..]);
                var lon     = BinaryPrimitives.ReadInt32LittleEndian(e[8..]);
                var level   = BinaryPrimitives.ReadInt16LittleEndian(e[12..]);
                if (address == Snapshot)
                    times.Add(DateTime.UnixEpoch.AddMilliseconds(((long)(uint)lat << 32) | (uint)lon));
                // The bits above the address say how it was received; the first one, that it is not a real address.
                else if (lat < NotAPosition && level is not (Ground or Unknown) && (address & 0x1000000) == 0)
                    onPosition(address & 0xffffff, lat / 1e6, lon / 1e6, level * 25);
            }
        }
        return times;
    }
}

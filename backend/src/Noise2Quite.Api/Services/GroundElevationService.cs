using System.Buffers.Binary;
using System.IO.Compression;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Height of the ground at a place (m above sea level), from the public Terrain Tiles: pictures whose
/// colours are heights, about 30 m between two values in Europe. No account, no key.
/// </summary>
public sealed class GroundElevationService(IHttpClientFactory http, ILogger<GroundElevationService> log)
{
    private const int Zoom = 13, Side = 256;
    private const string Tiles = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";

    /// <summary>Null when it could not be read: the caller goes on without it.</summary>
    public async Task<double?> AtAsync(double lat, double lon, CancellationToken ct = default)
    {
        if (Math.Abs(lat) > 85) return null;   // no tile there
        var (x, y) = Position(lat, lon);
        try
        {
            using var client = http.CreateClient(nameof(GroundElevationService));
            var picture = await client.GetByteArrayAsync($"{Tiles}/{Zoom}/{(int)x}/{(int)y}.png", ct);
            var (r, g, b) = Pixel(picture, (int)(x % 1 * Side), (int)(y % 1 * Side));
            return Math.Round(r * 256 + g + b / 256.0 - 32768, 1);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or InvalidDataException && !ct.IsCancellationRequested)
        {
            log.LogWarning("[Ground] The height at {Lat:F4}, {Lon:F4} could not be read: {Reason}", lat, lon, ex.Message);
            return null;
        }
    }

    /// <summary>Column and row of the tile, with how far the place is inside it.</summary>
    public static (double X, double Y) Position(double lat, double lon)
    {
        var n = 1 << Zoom;
        var y = (1 - Math.Asinh(Math.Tan(lat * Math.PI / 180)) / Math.PI) / 2 * n;
        return (Math.Min((lon + 180) / 360 * n, n - 1e-6), y);
    }

    /// <summary>One pixel of a PNG of 8 bits per colour, not interlaced: what these tiles are.</summary>
    public static (byte R, byte G, byte B) Pixel(byte[] png, int column, int row)
    {
        if (png.Length < 33 || BinaryPrimitives.ReadUInt64BigEndian(png) != 0x89504E470D0A1A0A) throw new InvalidDataException("Not a PNG.");
        var width  = BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(16));
        var height = BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(20));
        var size   = png[25] switch { 2 => 3, 6 => 4, _ => 0 };   // RGB, RGBA
        if (width != Side || height != Side || png[24] != 8 || size == 0 || png[28] != 0) throw new InvalidDataException("Unexpected kind of PNG.");

        using var packed = new MemoryStream();
        for (var at = 8; at + 12 <= png.Length;)
        {
            var length = BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(at));
            if (length < 0 || length > png.Length - at - 12) throw new InvalidDataException("Cut PNG.");
            if (png.AsSpan(at + 4, 4).SequenceEqual("IDAT"u8)) packed.Write(png, at + 8, length);
            at += length + 12;
        }
        packed.Position = 0;

        using var data = new ZLibStream(packed, CompressionMode.Decompress);
        byte[] line = new byte[width * size], above = new byte[width * size], filter = new byte[1];
        for (var r = 0; r <= row; r++)
        {
            (line, above) = (above, line);
            try { data.ReadExactly(filter); data.ReadExactly(line); }
            catch (EndOfStreamException) { throw new InvalidDataException("Cut PNG."); }
            for (var i = 0; i < line.Length; i++)
            {
                int left = i < size ? 0 : line[i - size], up = above[i], corner = i < size ? 0 : above[i - size];
                line[i] += filter[0] switch
                {
                    0 => 0, 1 => (byte)left, 2 => (byte)up, 3 => (byte)((left + up) / 2), 4 => (byte)Paeth(left, up, corner),
                    _ => throw new InvalidDataException("Unknown filter."),
                };
            }
        }
        return (line[column * size], line[column * size + 1], line[column * size + 2]);
    }

    private static int Paeth(int left, int up, int corner)
    {
        int a = Math.Abs(up - corner), b = Math.Abs(left - corner), c = Math.Abs(left + up - 2 * corner);
        return a <= b && a <= c ? left : b <= c ? up : corner;
    }
}

/// <summary>
/// Finds the ground of the points that do not have it: those saved before it existed, or while the
/// source did not answer. Their noise is computed with the height of the airport until then.
/// </summary>
public sealed class GroundFillService(PointsDataService points, GroundElevationService ground, ILogger<GroundFillService> log) : BackgroundService
{
    private static readonly TimeSpan Every = TimeSpan.FromMinutes(30);

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        using var timer = new PeriodicTimer(Every);
        do
        {
            try { await FillAsync(ct); }
            catch (Exception ex) when (ex is not OperationCanceledException) { log.LogError(ex, "[Ground] The heights could not be saved."); }
        }
        while (await timer.WaitForNextTickAsync(ct));
    }

    public async Task FillAsync(CancellationToken ct)
    {
        foreach (var point in points.WithoutGround())
            if (await ground.AtAsync(point.Lat, point.Lon, ct) is { } height) points.SetGround(point, height);
    }
}

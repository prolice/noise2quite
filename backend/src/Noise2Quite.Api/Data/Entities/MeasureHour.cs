namespace Noise2Quite.Api.Data.Entities;

/// <summary>
/// One hour of levels measured by a real sound level meter, second by second. These are the reference values
/// the virtual stations are compared with.
/// </summary>
public sealed class MeasureHour
{
    public long   Id      { get; set; }
    public string Airport { get; set; } = string.Empty;
    /// <summary>Number of the meter in the feed of its operator.</summary>
    public int    Station { get; set; }
    /// <summary>Hours since 1970, UTC.</summary>
    public long   Hour    { get; set; }
    /// <summary>Compressed: 3 600 little-endian 16-bit values, tenths of dB(A); <see cref="short.MinValue"/> where nothing was received.</summary>
    public byte[] Levels  { get; set; } = [];
    /// <summary>Compressed, when the meter has a weather mast: 60 minutes × wind m/s, direction, °C, hPa, rain, humidity (32-bit floats, NaN when unknown).</summary>
    public byte[]? Weather { get; set; }
    /// <summary>Seconds received in this hour.</summary>
    public int    Count   { get; set; }
    /// <summary>Among them, those the meter marked with a code other than 0.</summary>
    public int    Coded   { get; set; }
}

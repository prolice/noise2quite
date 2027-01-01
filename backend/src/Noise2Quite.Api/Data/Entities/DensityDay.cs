namespace Noise2Quite.Api.Data.Entities;

/// <summary>How many flights passed near each square of the map during one day at the airport. See <c>DensityGrid</c>.</summary>
public sealed class DensityDay
{
    public long   Id      { get; set; }
    public string Airport { get; set; } = string.Empty;
    /// <summary>Day at the airport, yyyy-MM-dd.</summary>
    public string Date    { get; set; } = string.Empty;
    /// <summary>How it was counted: a day counted in another way is counted again.</summary>
    public string Grid    { get; set; } = string.Empty;
    /// <summary>Share of the day with traffic data, 0 to 1.</summary>
    public double Recorded { get; set; }
    /// <summary>Flights by square, the whole day then the night only: 16 bits each, compressed.</summary>
    public byte[] Cells   { get; set; } = [];
}

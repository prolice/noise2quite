namespace Noise2Quite.Api.Data.Entities;

/// <summary>
/// Receipt of one official chart that an account handed in to show that it fetched the published routes of
/// an airport itself. The file is not kept: only what tells which file it was, and when.
/// </summary>
public sealed class RouteProof
{
    public int    Id     { get; set; }
    public string UserId { get; set; } = string.Empty;
    public string Icao   { get; set; } = string.Empty;
    /// <summary>Which of the charts asked for, as the administrator named it.</summary>
    public string DocumentId { get; set; } = string.Empty;
    /// <summary>Fingerprint of the file received. The receipt counts while it is the one of the chart in force.</summary>
    public string Sha256   { get; set; } = string.Empty;
    public string FileName { get; set; } = string.Empty;
    public long   Bytes    { get; set; }
    public DateTimeOffset ReceivedUtc { get; set; }
}

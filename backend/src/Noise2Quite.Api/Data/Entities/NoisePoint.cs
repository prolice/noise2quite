namespace Noise2Quite.Api.Data.Entities;

/// <summary>
/// A virtual noise point that is not, or no longer, as in the file shipped with the application:
/// a private one, a public one added online, or the change made to a shipped one.
/// </summary>
public sealed class NoisePoint
{
    public int    Id       { get; set; }
    public string Airport  { get; set; } = string.Empty;
    public string PointId  { get; set; } = string.Empty;
    public string Name     { get; set; } = string.Empty;
    public double Lat      { get; set; }
    public double Lon      { get; set; }
    public bool   Enabled  { get; set; } = true;
    public double InfluenceRadiusKm { get; set; }
    public double ConeHalfAngleDeg  { get; set; }

    /// <summary>Height of the ground (m above sea level). Null: not read yet.</summary>
    public double? GroundM { get; set; }

    /// <summary>How it measures, as JSON (<c>StationSettings</c>). Null: the default settings.</summary>
    public string? Settings { get; set; }

    /// <summary>The only person who sees it. Null: public.</summary>
    public string?  OwnerId { get; set; }
    public AppUser? Owner   { get; set; }

    /// <summary>Unix seconds when a temporary point ends, moved on while its owner is there. Null: it is kept.</summary>
    public long? ExpiresUtc { get; set; }

    /// <summary>A shipped point that was deleted: the file still has it.</summary>
    public bool Deleted { get; set; }
}

/// <summary>A setting that an administrator changes while the application runs.</summary>
public sealed class AppSetting
{
    public string Key   { get; set; } = string.Empty;
    public string Value { get; set; } = string.Empty;
}

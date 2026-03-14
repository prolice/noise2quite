namespace Noise2Quite.Api.Data.Entities;

/// <summary>
/// Refresh token persisted in the database.
/// Supports token rotation and revocation.
/// </summary>
public sealed class RefreshToken
{
    public int    Id     { get; set; }
    public string UserId { get; set; } = string.Empty;
    public AppUser User  { get; set; } = null!;

    /// <summary>SHA-256 hash of the actual token value sent to the client.</summary>
    public string TokenHash { get; set; } = string.Empty;

    public DateTimeOffset CreatedAt  { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset ExpiresAt  { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }

    /// <summary>When a token is rotated, points to its replacement.</summary>
    public int? ReplacedByTokenId { get; set; }

    /// <summary>Optional device/user-agent identifier for audit purposes.</summary>
    public string? DeviceInfo { get; set; }

    public bool IsActive => RevokedAt == null && ExpiresAt > DateTimeOffset.UtcNow;
}


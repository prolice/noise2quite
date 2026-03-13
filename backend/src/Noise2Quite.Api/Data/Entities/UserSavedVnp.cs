namespace Noise2Quite.Api.Data.Entities;

/// <summary>
/// A virtual noise point bookmarked/saved by a user.
/// Stores VNP identifiers and optional user-supplied metadata as JSON.
/// </summary>
public sealed class UserSavedVnp
{
    public int    Id     { get; set; }
    public string UserId { get; set; } = string.Empty;
    public AppUser User  { get; set; } = null!;

    /// <summary>The VNP identifier from the business domain.</summary>
    public string VnpId { get; set; } = string.Empty;

    /// <summary>User-supplied friendly name / label for the saved VNP.</summary>
    public string? Name { get; set; }

    /// <summary>Optional JSON blob with additional user-specific data for this VNP.</summary>
    public string? DataJson { get; set; }

    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset UpdatedAt { get; set; } = DateTimeOffset.UtcNow;
}


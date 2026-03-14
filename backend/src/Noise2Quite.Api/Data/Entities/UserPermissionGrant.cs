namespace Noise2Quite.Api.Data.Entities;

/// <summary>Grants a specific permission directly to a user, beyond their access-level defaults.</summary>
public sealed class UserPermissionGrant
{
    public string UserId       { get; set; } = string.Empty;
    public AppUser User        { get; set; } = null!;

    public int PermissionId    { get; set; }
    public Permission Permission { get; set; } = null!;

    public DateTimeOffset GrantedAt { get; set; } = DateTimeOffset.UtcNow;
    public string? GrantedBy        { get; set; }
}


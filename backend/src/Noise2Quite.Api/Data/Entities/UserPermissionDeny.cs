namespace Noise2Quite.Api.Data.Entities;

/// <summary>Denies a specific permission for a user, overriding their access-level grant.</summary>
public sealed class UserPermissionDeny
{
    public string UserId       { get; set; } = string.Empty;
    public AppUser User        { get; set; } = null!;

    public int PermissionId    { get; set; }
    public Permission Permission { get; set; } = null!;

    public DateTimeOffset DeniedAt { get; set; } = DateTimeOffset.UtcNow;
    public string? DeniedBy        { get; set; }
}


namespace Noise2Quite.Api.Data.Entities;

/// <summary>
/// User access tier – Guest, Member, Premium, PowerUser, Admin, SuperAdmin.
/// Each level carries a set of default permissions.
/// </summary>
public sealed class AccessLevel
{
    /// <summary>Seeded in AppDbContext; the only level nobody can act on from below.</summary>
    public const int SuperAdminId = 6;

    public int    Id          { get; set; }
    public string Name        { get; set; } = string.Empty;
    public string? Description { get; set; }
    public bool   IsDefault   { get; set; }
    public int    SortOrder   { get; set; }

    public ICollection<AccessLevelPermission> AccessLevelPermissions { get; set; } = [];
}


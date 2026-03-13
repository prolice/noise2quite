namespace Noise2Quite.Api.Data.Entities;

/// <summary>
/// Feature-level permission definition.
/// Permission codes follow the pattern Category.Action (e.g. Vnp.Create, Admin.ManageUsers).
/// </summary>
public sealed class Permission
{
    public int     Id          { get; set; }
    public string  Code        { get; set; } = string.Empty;
    public string  DisplayName { get; set; } = string.Empty;
    public string? Description { get; set; }
    public string  Category    { get; set; } = string.Empty;
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;

    public ICollection<AccessLevelPermission> AccessLevelPermissions { get; set; } = [];
}


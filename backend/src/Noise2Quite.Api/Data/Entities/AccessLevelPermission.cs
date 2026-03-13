namespace Noise2Quite.Api.Data.Entities;

/// <summary>Join entity linking an AccessLevel to its default permissions.</summary>
public sealed class AccessLevelPermission
{
    public int AccessLevelId { get; set; }
    public AccessLevel AccessLevel { get; set; } = null!;

    public int PermissionId { get; set; }
    public Permission Permission { get; set; } = null!;
}


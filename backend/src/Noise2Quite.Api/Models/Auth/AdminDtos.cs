using System.ComponentModel.DataAnnotations;

namespace Noise2Quite.Api.Models.Auth;

// ── Paginated result wrapper ──────────────────────────────────────────────────

public sealed record PaginatedResult<T>(
    IReadOnlyList<T> Items,
    int TotalCount,
    int Page,
    int PageSize
);

// ── User list item ────────────────────────────────────────────────────────────

public sealed record UserListItemDto(
    string Id,
    string Username,
    string Email,
    string? DisplayName,
    string AccountStatus,
    string AccessLevel,
    int    AccessLevelId,
    DateTimeOffset CreatedAt,
    DateTimeOffset? LastLoginAt,
    IReadOnlyList<string> Providers,
    bool   IsSystemAccount
);

// ── User detail (admin view) ──────────────────────────────────────────────────

public sealed record AdminUserDetailDto(
    string Id,
    string Username,
    string Email,
    string? FirstName,
    string? LastName,
    string? DisplayName,
    string? Phone,
    string? AvatarUrl,
    string AccountStatus,
    string AccessLevel,
    int    AccessLevelId,
    bool   IsSystemAccount,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    DateTimeOffset? LastLoginAt,
    IReadOnlyList<ExternalProviderDto> ExternalProviders,
    IReadOnlyList<string> EffectivePermissions,
    IReadOnlyList<PermissionOverrideDto> PermissionOverrides,
    bool TwoFactorEnabled
);

// ── Permission override ───────────────────────────────────────────────────────

public sealed record PermissionOverrideDto(
    int    PermissionId,
    string PermissionCode,
    string Type   // "Grant" or "Deny"
);

// ── Admin requests ────────────────────────────────────────────────────────────

public sealed record SetAccessLevelRequest
{
    [Required]
    public int AccessLevelId { get; init; }
}

public sealed record SetAccountStatusRequest
{
    [Required]
    public string Status { get; init; } = string.Empty;  // Active, Disabled, etc.
}

public sealed record SetPermissionOverrideRequest
{
    [Required]
    public int PermissionId { get; init; }

    /// <summary>"Grant" or "Deny"</summary>
    [Required]
    public string Type { get; init; } = string.Empty;
}

// ── Access level DTO ──────────────────────────────────────────────────────────

public sealed record AccessLevelDto(
    int    Id,
    string Name,
    string? Description,
    bool   IsDefault,
    int    SortOrder,
    IReadOnlyList<PermissionDto> Permissions
);

public sealed record CreateAccessLevelRequest
{
    [Required, MaxLength(64)]
    public string Name { get; init; } = string.Empty;

    [MaxLength(256)]
    public string? Description { get; init; }

    public int SortOrder { get; init; }
    [Required]
    public IReadOnlyList<int> PermissionIds { get; init; } = [];
}

public sealed record UpdateAccessLevelRequest
{
    [MaxLength(64)]
    public string? Name { get; init; }

    [MaxLength(256)]
    public string? Description { get; init; }

    public int? SortOrder { get; init; }
    public IReadOnlyList<int>? PermissionIds { get; init; }
}

// ── Permission DTO ────────────────────────────────────────────────────────────

public sealed record PermissionDto(
    int    Id,
    string Code,
    string DisplayName,
    string? Description,
    string Category
);

// ── Admin user query params ───────────────────────────────────────────────────

public sealed record AdminUserQuery
{
    public string? Search        { get; init; }
    public int?    AccessLevelId { get; init; }
    public string? Status        { get; init; }
    public string? Provider      { get; init; }
    public int     Page          { get; init; } = 1;
    public int     PageSize      { get; init; } = 25;
}


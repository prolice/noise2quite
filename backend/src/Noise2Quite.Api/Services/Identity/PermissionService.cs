using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data;

namespace Noise2Quite.Api.Services.Identity;

/// <summary>
/// Resolves effective permissions for a user by combining:
///   1. Permissions inherited from the user's AccessLevel
///   2. + UserPermissionGrants (direct extra grants)
///   3. − UserPermissionDenies (direct denies override everything)
/// </summary>
public sealed class PermissionService
{
    private readonly AppDbContext _db;

    public PermissionService(AppDbContext db) => _db = db;

    /// <summary>Returns the list of effective permission codes for a user.</summary>
    public async Task<IReadOnlyList<string>> GetEffectivePermissionsAsync(string userId)
    {
        // 1. Access-level permissions
        var user = await _db.Users
            .AsNoTracking()
            .Where(u => u.Id == userId)
            .Select(u => new { u.AccessLevelId })
            .FirstOrDefaultAsync();

        if (user is null || await MustChangePasswordAsync(userId)) return [];

        var levelPermissions = await _db.AccessLevelPermissions
            .AsNoTracking()
            .Where(alp => alp.AccessLevelId == user.AccessLevelId)
            .Select(alp => alp.Permission.Code)
            .ToListAsync();

        // 2. Extra grants
        var grants = await _db.UserPermissionGrants
            .AsNoTracking()
            .Where(g => g.UserId == userId)
            .Select(g => g.Permission.Code)
            .ToListAsync();

        // 3. Denies
        var denies = (await _db.UserPermissionDenies
            .AsNoTracking()
            .Where(d => d.UserId == userId)
            .Select(d => d.Permission.Code)
            .ToListAsync())
            .ToHashSet();

        var effective = levelPermissions
            .Union(grants)
            .Where(p => !denies.Contains(p))
            .Distinct()
            .OrderBy(p => p)
            .ToList();

        return effective;
    }

    /// <summary>True until the user replaces a password chosen by someone else; no permission meanwhile.</summary>
    public Task<bool> MustChangePasswordAsync(string userId)
        => _db.UserClaims.AnyAsync(c => c.UserId == userId && c.ClaimType == PasswordChange.ClaimType);

    /// <summary>Checks whether a user has a specific permission.</summary>
    public async Task<bool> HasPermissionAsync(string userId, string permissionCode)
    {
        var perms = await GetEffectivePermissionsAsync(userId);
        return perms.Contains(permissionCode);
    }
}



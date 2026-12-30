using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;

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

    private readonly bool _askSecondStep;

    public PermissionService(AppDbContext db, IOptions<TwoFactorSettings> twoFactor)
        => (_db, _askSecondStep) = (db, twoFactor.Value.RequiredForAdministrators);

    /// <summary>
    /// The permissions that the account can use now: none while its password is one to change, none of the
    /// administration while an administrator has no second step.
    /// </summary>
    public async Task<IReadOnlyList<string>> GetEffectivePermissionsAsync(string userId)
    {
        if (await MustChangePasswordAsync(userId)) return [];
        var held = await GetHeldPermissionsAsync(userId);
        return await LacksSecondStepAsync(userId, held) ? held.Where(p => !PermissionCodes.Administration.Contains(p)).ToList() : held;
    }

    /// <summary>True for an administrator who must turn the second step on to get the administration.</summary>
    public async Task<bool> MustEnableTwoFactorAsync(string userId) => await LacksSecondStepAsync(userId, await GetHeldPermissionsAsync(userId));

    private async Task<bool> LacksSecondStepAsync(string userId, IReadOnlyList<string> held)
        => _askSecondStep && held.Contains(PermissionCodes.ViewAdminPanel) && !await _db.Users.AnyAsync(u => u.Id == userId && u.TwoFactorEnabled);

    /// <summary>All that the account was given, also what it cannot use yet.</summary>
    public async Task<IReadOnlyList<string>> GetHeldPermissionsAsync(string userId)
    {
        // 1. Access-level permissions
        var user = await _db.Users
            .AsNoTracking()
            .Where(u => u.Id == userId)
            .Select(u => new { u.AccessLevelId })
            .FirstOrDefaultAsync();

        if (user is null) return [];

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



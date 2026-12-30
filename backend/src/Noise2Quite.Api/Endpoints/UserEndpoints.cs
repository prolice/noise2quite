using System.Security.Claims;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models.Auth;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Endpoints;

/// <summary>
/// User endpoints – profile management, preferences, saved VNPs.
/// All require a valid JWT Bearer token.
/// </summary>
public static class UserEndpoints
{
    public static IEndpointRouteBuilder MapUserEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/user")
                       .WithTags("User")
                       .RequireAuthorization("AuthenticatedUser");

        // Profile
        group.MapGet("profile",      GetProfile).WithName("GetUserProfile");
        group.MapPut("profile",      UpdateProfile).WithName("UpdateUserProfile");
        group.MapPut("password",     ChangePassword).WithName("ChangePassword")
             .RequireRateLimiting(RateLimits.Login);
        group.MapGet("permissions",  GetPermissions).WithName("GetUserPermissions");

        // Deletion: POST, as a DELETE request should have no body
        group.MapPost("delete",      DeleteAccount).WithName("DeleteOwnAccount")
             .RequireRateLimiting(RateLimits.Login);

        // Second step of the sign-in
        group.MapGet("two-factor",          GetTwoFactor).WithName("GetTwoFactor");
        group.MapPost("two-factor/setup",   BeginTwoFactor).WithName("BeginTwoFactor").RequireRateLimiting(RateLimits.Login);
        group.MapPost("two-factor/enable",  EnableTwoFactor).WithName("EnableTwoFactor").RequireRateLimiting(RateLimits.Login);
        group.MapPost("two-factor/disable", DisableTwoFactor).WithName("DisableTwoFactor").RequireRateLimiting(RateLimits.Login);
        group.MapPost("two-factor/codes",   RenewRecoveryCodes).WithName("RenewRecoveryCodes").RequireRateLimiting(RateLimits.Login);

        // Preferences
        group.MapGet("preferences",  GetPreferences).WithName("GetUserPreferences");
        group.MapPut("preferences",  SavePreferences).WithName("SaveUserPreferences");

        // Saved VNPs
        group.MapGet("vnps",         GetSavedVnps).WithName("GetSavedVnps");
        group.MapPost("vnps",        SaveVnp).WithName("SaveVnp");
        group.MapDelete("vnps/{id}", DeleteVnp).WithName("DeleteSavedVnp");

        // External providers
        group.MapGet("providers",    GetProviders).WithName("GetLinkedProviders");

        return app;
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private static string? GetUserId(ClaimsPrincipal principal) =>
        principal.FindFirstValue(ClaimTypes.NameIdentifier)
        ?? principal.FindFirstValue("sub");

    // ── Profile ───────────────────────────────────────────────────────────────

    private static async Task<IResult> GetProfile(
        ClaimsPrincipal principal,
        UserManager<AppUser> userManager,
        PermissionService permissionService,
        AppDbContext db)
    {
        var userId = GetUserId(principal);
        if (userId is null) return Results.Unauthorized();

        var user = await db.Users
            .Include(u => u.AccessLevel)
            .FirstOrDefaultAsync(u => u.Id == userId);

        if (user is null) return Results.NotFound();

        var permissions = await permissionService.GetEffectivePermissionsAsync(userId);
        var logins = await userManager.GetLoginsAsync(user);
        var providers = logins.Select(l => new ExternalProviderDto(l.LoginProvider, l.ProviderKey)).ToList();

        return Results.Ok(new UserProfileDto(
            Id:                user.Id,
            Username:          user.UserName ?? string.Empty,
            Email:             user.Email ?? string.Empty,
            FirstName:         user.FirstName,
            LastName:          user.LastName,
            DisplayName:       user.DisplayName,
            Phone:             user.PhoneNumber,
            AvatarUrl:         user.AvatarUrl,
            PreferredLanguage: user.PreferredLanguage,
            TimeZone:          user.TimeZone,
            Theme:             user.Theme,
            AccountStatus:     user.AccountStatus.ToString(),
            AccessLevel:       user.AccessLevel.Name,
            AccessLevelId:     user.AccessLevelId,
            CreatedAt:         user.CreatedAt,
            UpdatedAt:         user.UpdatedAt,
            LastLoginAt:       user.LastLoginAt,
            Permissions:       permissions,
            ExternalProviders: providers,
            HasPassword:       user.PasswordHash is not null
        ));
    }

    private static async Task<IResult> UpdateProfile(
        UpdateProfileRequest req,
        ClaimsPrincipal principal,
        UserManager<AppUser> userManager)
    {
        var userId = GetUserId(principal);
        if (userId is null) return Results.Unauthorized();

        var user = await userManager.FindByIdAsync(userId);
        if (user is null) return Results.NotFound();

        if (req.FirstName is not null)         user.FirstName         = req.FirstName;
        if (req.LastName is not null)          user.LastName          = req.LastName;
        if (req.DisplayName is not null)      user.DisplayName       = req.DisplayName;
        if (req.Phone is not null)            user.PhoneNumber       = req.Phone;
        if (req.AvatarUrl is not null)        user.AvatarUrl         = req.AvatarUrl;
        if (req.PreferredLanguage is not null) user.PreferredLanguage = req.PreferredLanguage;
        if (req.TimeZone is not null)         user.TimeZone          = req.TimeZone;
        if (req.Theme is not null)            user.Theme             = req.Theme;

        user.UpdatedAt = DateTimeOffset.UtcNow;
        await userManager.UpdateAsync(user);

        return Results.NoContent();
    }

    // ── Change password ───────────────────────────────────────────────────────

    private static async Task<IResult> ChangePassword(
        ChangePasswordRequest req,
        ClaimsPrincipal principal,
        HttpContext context,
        UserManager<AppUser> userManager,
        SignInThrottle throttle,
        TokenService tokenService,
        ILoggerFactory loggers)
    {
        var userId = GetUserId(principal);
        if (userId is null) return Results.Unauthorized();

        var user = await userManager.FindByIdAsync(userId);
        if (user is null) return Results.NotFound();

        if (req.NewPassword == req.CurrentPassword)
            return Results.ValidationProblem(new Dictionary<string, string[]>
                { ["errors"] = ["The new password must differ from the current one."] });

        // Whoever holds an open session must not be able to guess the password here.
        var log = loggers.CreateLogger(AdminGuard.AuditCategory);
        if (!throttle.TryStart(user.Id, context.Connection.RemoteIpAddress))
        {
            log.LogWarning("[Auth] Password change refused for {UserId}: too many failures", user.Id);
            return Results.Json(new { error = "Too many wrong passwords. Wait 15 minutes and try again." },
                statusCode: StatusCodes.Status429TooManyRequests);
        }

        var result = await userManager.ChangePasswordAsync(user, req.CurrentPassword, req.NewPassword);
        if (result.Errors.Any(e => e.Code == nameof(IdentityErrorDescriber.PasswordMismatch)))
            log.LogWarning("[Auth] Password change refused for {UserId}: wrong password", user.Id);
        else
            throttle.Succeeded(user.Id, context.Connection.RemoteIpAddress);   // only the new one can be wrong
        if (!result.Succeeded)
        {
            var errors = result.Errors.Select(e => e.Description).ToArray();
            return Results.ValidationProblem(
                new Dictionary<string, string[]> { ["errors"] = errors });
        }

        await PasswordChange.DoneAsync(userManager, user);
        // Every session ends; whoever changed the password goes on with a new one.
        await tokenService.RevokeAllAsync(user.Id);
        return Results.Ok(await tokenService.CreateTokenPairAsync(user));
    }

    // ── Delete the account ────────────────────────────────────────────────────

    private static async Task<IResult> DeleteAccount(
        DeleteAccountRequest req,
        ClaimsPrincipal principal,
        HttpContext context,
        UserManager<AppUser> userManager,
        SignInThrottle throttle,
        AccountRemoval removal,
        AdminGuard guard)
    {
        var userId = GetUserId(principal);
        if (userId is null) return Results.Unauthorized();

        var user = await userManager.FindByIdAsync(userId);
        if (user is null) return Results.NotFound();

        if (user.IsSystemAccount)
            return Results.Conflict(new { error = "The first administrator account cannot be deleted." });
        if (await guard.KeepASuperAdminAsync(user, "DeleteOwnAccount") is { } last) return last;

        // An open session is not enough: it may have been left open. Without a password, the address is typed.
        if (!throttle.TryStart(user.Id, context.Connection.RemoteIpAddress))
            return Results.Json(new { error = "Too many wrong passwords. Wait 15 minutes and try again." },
                statusCode: StatusCodes.Status429TooManyRequests);
        var confirmed = user.PasswordHash is null
            ? string.Equals(req.Confirmation.Trim(), user.Email, StringComparison.OrdinalIgnoreCase)
            : await userManager.CheckPasswordAsync(user, req.Confirmation);
        if (!confirmed) return Results.BadRequest(new { error = "This is not right. The account was not deleted." });

        var result = await removal.RemoveAsync(user);
        if (!result.Succeeded) return Results.Problem("The account could not be deleted.");
        guard.Done("DeleteOwnAccount", userId);
        return Results.NoContent();
    }

    // ── Second step of the sign-in ────────────────────────────────────────────

    internal static IResult CodeRefused(TwoFactor.Answer answer) => answer == TwoFactor.Answer.TooMany
        ? Results.Json(new { error = "Too many wrong codes. Wait 15 minutes and try again." }, statusCode: StatusCodes.Status429TooManyRequests)
        : Results.BadRequest(new { error = "This code is not right, or has already been used." });

    private static async Task<IResult> GetTwoFactor(
        ClaimsPrincipal principal, UserManager<AppUser> userManager, PermissionService permissions, TwoFactor twoFactor)
    {
        if (await userManager.FindByIdAsync(GetUserId(principal) ?? "") is not { } user) return Results.NotFound();
        return Results.Ok(new TwoFactorState(user.TwoFactorEnabled, await permissions.MustEnableTwoFactorAsync(user.Id),
            user.TwoFactorEnabled ? await twoFactor.CodesLeftAsync(user) : 0));
    }

    private static async Task<IResult> BeginTwoFactor(
        TwoFactorBegin req, ClaimsPrincipal principal, HttpContext context, UserManager<AppUser> userManager,
        SignInThrottle throttle, TwoFactor twoFactor)
    {
        if (await userManager.FindByIdAsync(GetUserId(principal) ?? "") is not { } user) return Results.NotFound();
        if (user.TwoFactorEnabled) return Results.Conflict(new { error = "The second step is already on." });

        // Whoever finds an open session must not be able to shut the owner out with their own phone.
        if (user.PasswordHash is not null)
        {
            if (!throttle.TryStart(user.Id, context.Connection.RemoteIpAddress))
                return Results.Json(new { error = "Too many wrong passwords. Wait 15 minutes and try again." },
                    statusCode: StatusCodes.Status429TooManyRequests);
            if (!await userManager.CheckPasswordAsync(user, req.Password)) return Results.BadRequest(new { error = "This password is not right." });
            throttle.Succeeded(user.Id, context.Connection.RemoteIpAddress);
        }

        var (secret, uri) = await twoFactor.BeginAsync(user);
        return Results.Ok(new TwoFactorSetup(secret, uri));
    }

    private static async Task<IResult> EnableTwoFactor(
        TwoFactorCode req, ClaimsPrincipal principal, HttpContext context, UserManager<AppUser> userManager,
        TwoFactor twoFactor, TokenService tokenService, AdminGuard guard)
    {
        if (await userManager.FindByIdAsync(GetUserId(principal) ?? "") is not { } user) return Results.NotFound();
        if (user.TwoFactorEnabled) return Results.Conflict(new { error = "The second step is already on." });

        // The first code proves that the application holds the secret: nobody is shut out by a bad reading.
        var answer = await twoFactor.CheckAsync(user, req.Code, context.Connection.RemoteIpAddress);
        if (answer != TwoFactor.Answer.Right) return CodeRefused(answer);

        var codes = await twoFactor.EnableAsync(user);
        await tokenService.RevokeAllAsync(user.Id);
        guard.Done("EnableTwoFactor", user.Id);
        return Results.Ok(new TwoFactorEnabled(codes, await tokenService.CreateTokenPairAsync(user)));
    }

    private static async Task<IResult> DisableTwoFactor(
        TwoFactorCode req, ClaimsPrincipal principal, HttpContext context, UserManager<AppUser> userManager,
        TwoFactor twoFactor, TokenService tokenService, AdminGuard guard)
    {
        if (await userManager.FindByIdAsync(GetUserId(principal) ?? "") is not { TwoFactorEnabled: true } user) return Results.NotFound();
        var answer = await twoFactor.CheckAsync(user, req.Code, context.Connection.RemoteIpAddress);
        if (answer != TwoFactor.Answer.Right) return CodeRefused(answer);

        await twoFactor.DisableAsync(user);
        await tokenService.RevokeAllAsync(user.Id);
        guard.Done("DisableTwoFactor", user.Id);
        return Results.Ok(await tokenService.CreateTokenPairAsync(user));
    }

    private static async Task<IResult> RenewRecoveryCodes(
        TwoFactorCode req, ClaimsPrincipal principal, HttpContext context, UserManager<AppUser> userManager, TwoFactor twoFactor, AdminGuard guard)
    {
        if (await userManager.FindByIdAsync(GetUserId(principal) ?? "") is not { TwoFactorEnabled: true } user) return Results.NotFound();
        var answer = await twoFactor.CheckAsync(user, req.Code, context.Connection.RemoteIpAddress);
        if (answer != TwoFactor.Answer.Right) return CodeRefused(answer);

        guard.Done("RenewRecoveryCodes", user.Id);
        return Results.Ok(new NewRecoveryCodes(await twoFactor.NewCodesAsync(user)));
    }

    // ── Permissions ───────────────────────────────────────────────────────────

    private static async Task<IResult> GetPermissions(
        ClaimsPrincipal principal,
        PermissionService permissionService)
    {
        var userId = GetUserId(principal);
        if (userId is null) return Results.Unauthorized();

        var perms = await permissionService.GetEffectivePermissionsAsync(userId);
        return Results.Ok(perms);
    }

    // ── Preferences ───────────────────────────────────────────────────────────

    private static async Task<IResult> GetPreferences(
        ClaimsPrincipal principal,
        AppDbContext db)
    {
        var userId = GetUserId(principal);
        if (userId is null) return Results.Unauthorized();

        var prefs = await db.UserPreferences
            .Where(p => p.UserId == userId)
            .Select(p => new PreferenceDto(p.Key, p.JsonValue))
            .ToListAsync();

        return Results.Ok(prefs);
    }

    private const int MaxKept = 100, MaxJson = 16_000;

    private static async Task<IResult> SavePreferences(
        SavePreferencesRequest req,
        ClaimsPrincipal principal,
        AppDbContext db)
    {
        var userId = GetUserId(principal);
        if (userId is null) return Results.Unauthorized();

        // Anyone can register: what an account keeps here is small and counted.
        if (req.Preferences.Count > MaxKept || req.Preferences.Any(p => p is not { Key.Length: > 0 and <= 128, JsonValue.Length: <= MaxJson }))
            return Results.Problem($"At most {MaxKept} preferences, each with a key of 128 characters and a value of {MaxJson} at most.", statusCode: 400);
        var keys = req.Preferences.Select(p => p.Key).ToList();
        if (await db.UserPreferences.CountAsync(p => p.UserId == userId && !keys.Contains(p.Key)) + keys.Distinct().Count() > MaxKept)
            return Results.Problem($"An account keeps {MaxKept} preferences at most.", statusCode: 400);

        foreach (var pref in req.Preferences)
        {
            var existing = await db.UserPreferences
                .FirstOrDefaultAsync(p => p.UserId == userId && p.Key == pref.Key);

            if (existing is not null)
            {
                existing.JsonValue = pref.JsonValue;
                existing.UpdatedAt = DateTimeOffset.UtcNow;
            }
            else
            {
                db.UserPreferences.Add(new UserPreference
                {
                    UserId    = userId,
                    Key       = pref.Key,
                    JsonValue = pref.JsonValue,
                });
            }
        }

        await db.SaveChangesAsync();
        return Results.NoContent();
    }

    // ── Saved VNPs ────────────────────────────────────────────────────────────

    private static async Task<IResult> GetSavedVnps(
        ClaimsPrincipal principal,
        AppDbContext db)
    {
        var userId = GetUserId(principal);
        if (userId is null) return Results.Unauthorized();

        // EF Core SQLite throws NotSupportedException for DateTimeOffset in
        // ORDER BY. Materialise the per-user VNP list first (always small),
        // then sort with LINQ to Objects.
        var vnps = (await db.UserSavedVnps
            .Where(v => v.UserId == userId)
            .Select(v => new SavedVnpDto(v.Id, v.VnpId, v.Name, v.DataJson, v.CreatedAt))
            .ToListAsync())
            .OrderByDescending(v => v.CreatedAt)
            .ToList();

        return Results.Ok(vnps);
    }

    private static async Task<IResult> SaveVnp(
        SaveVnpRequest req,
        ClaimsPrincipal principal,
        AppDbContext db)
    {
        var userId = GetUserId(principal);
        if (userId is null) return Results.Unauthorized();

        if (req.DataJson?.Length > MaxJson) return Results.Problem($"The data are {MaxJson} characters at most.", statusCode: 400);

        var existing = await db.UserSavedVnps
            .FirstOrDefaultAsync(v => v.UserId == userId && v.VnpId == req.VnpId);
        if (existing is null && await db.UserSavedVnps.CountAsync(v => v.UserId == userId) >= MaxKept)
            return Results.Problem($"An account keeps {MaxKept} saved points at most.", statusCode: 400);

        if (existing is not null)
        {
            existing.Name     = req.Name;
            existing.DataJson = req.DataJson;
            existing.UpdatedAt = DateTimeOffset.UtcNow;
        }
        else
        {
            db.UserSavedVnps.Add(new UserSavedVnp
            {
                UserId   = userId,
                VnpId    = req.VnpId,
                Name     = req.Name,
                DataJson = req.DataJson,
            });
        }

        await db.SaveChangesAsync();
        return Results.Created();
    }

    private static async Task<IResult> DeleteVnp(
        int id,
        ClaimsPrincipal principal,
        AppDbContext db)
    {
        var userId = GetUserId(principal);
        if (userId is null) return Results.Unauthorized();

        var vnp = await db.UserSavedVnps
            .FirstOrDefaultAsync(v => v.Id == id && v.UserId == userId);

        if (vnp is null) return Results.NotFound();

        db.UserSavedVnps.Remove(vnp);
        await db.SaveChangesAsync();
        return Results.NoContent();
    }

    // ── External providers ────────────────────────────────────────────────────

    private static async Task<IResult> GetProviders(
        ClaimsPrincipal principal,
        UserManager<AppUser> userManager)
    {
        var userId = GetUserId(principal);
        if (userId is null) return Results.Unauthorized();

        var user = await userManager.FindByIdAsync(userId);
        if (user is null) return Results.NotFound();

        var logins = await userManager.GetLoginsAsync(user);
        var result = logins.Select(l => new ExternalProviderDto(l.LoginProvider, l.ProviderKey)).ToList();
        return Results.Ok(result);
    }
}

using System.Security.Claims;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;

namespace Noise2Quite.Api.Services.Identity;

/// <summary>
/// Creates the first super administrator. Development: the account of docs/LOCAL_SETUP.md.
/// Anywhere else: only from the InitialAdmin settings, with a password to change at first login.
/// </summary>
public static class AdminSeeder
{
    public const string Section                = "InitialAdmin";
    public const string DevelopmentPassword    = "Admin123!";
    public const int    MinInitialPasswordSize = PasswordRules.MinLength;

    public static async Task EnsureAdminAsync(
        AppDbContext db, UserManager<AppUser> users, IConfiguration config, bool isDevelopment, ILogger log)
    {
        if (await db.Users.AnyAsync(u => u.AccessLevelId == AccessLevel.SuperAdminId)) return;

        if (isDevelopment)
        {
            await CreateAsync(users, "admin", "admin@noise2quite.local", DevelopmentPassword, mustChange: false, log);
            return;
        }

        var section  = config.GetSection(Section);
        var email    = section["Email"];
        var password = section["Password"];
        if (string.IsNullOrWhiteSpace(email) || string.IsNullOrWhiteSpace(password))
        {
            log.LogWarning("[Seed] No super administrator exists. Set InitialAdmin__Email and InitialAdmin__Password, then restart.");
            return;
        }
        if (password.Length < MinInitialPasswordSize)
        {
            log.LogError("[Seed] InitialAdmin__Password is too short ({Min} characters at least): no administrator created.",
                MinInitialPasswordSize);
            return;
        }
        await CreateAsync(users, section["Username"] ?? "admin", email, password, mustChange: true, log);
    }

    private static async Task CreateAsync(
        UserManager<AppUser> users, string username, string email, string password, bool mustChange, ILogger log)
    {
        var admin = new AppUser
        {
            UserName        = username,
            Email           = email,
            DisplayName     = "Administrator",
            AccessLevelId   = AccessLevel.SuperAdminId,
            AccountStatus   = AccountStatus.Active,
            EmailConfirmed  = true,
            IsSystemAccount = true,   // cannot be deleted
        };
        // The known password of a developer's computer follows no rule.
        if (!mustChange) admin.PasswordHash = users.PasswordHasher.HashPassword(admin, password);
        var result = mustChange ? await users.CreateAsync(admin, password) : await users.CreateAsync(admin);
        if (result.Succeeded && mustChange)
            result = await users.AddClaimAsync(admin, new Claim(PasswordChange.ClaimType, "true"));

        if (result.Succeeded)
            log.LogInformation("[Seed] Super administrator {Username} created.", username);
        else
            log.LogError("[Seed] Super administrator not created: {Errors}",
                string.Join("; ", result.Errors.Select(e => e.Description)));
    }
}

/// <summary>Accounts whose password was chosen by someone else: no permission until it is changed.</summary>
public static class PasswordChange
{
    public const string ClaimType = "must_change_password";

    public static async Task DoneAsync(UserManager<AppUser> users, AppUser user)
    {
        var claims = (await users.GetClaimsAsync(user)).Where(c => c.Type == ClaimType).ToList();
        if (claims.Count > 0) await users.RemoveClaimsAsync(user, claims);
    }
}

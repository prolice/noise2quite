using System.Net;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;

namespace Noise2Quite.Api.Services.Identity;

public sealed class TwoFactorSettings
{
    public const string Section = "TwoFactor";

    /// <summary>An account that may open the administration gets none of it before its second step is on.</summary>
    public bool RequiredForAdministrators { get; init; } = true;

    /// <summary>
    /// Address of an account whose second step is turned off when the API starts: the way back for the only
    /// administrator who lost both phone and recovery codes. To be removed once used.
    /// </summary>
    public string? ResetFor { get; init; }
}

/// <summary>
/// Second step of a sign-in: the code of an application on the phone (TOTP), or one of ten recovery codes,
/// each good once. Asked after the password and after Google, Facebook or X.
/// </summary>
public sealed class TwoFactor(
    UserManager<AppUser> users, IUserStore<AppUser> store, AppDbContext db, SignInThrottle throttle, IDataProtectionProvider protection)
{
    public const int RecoveryCodes = 10;

    /// <summary>Claim of an account whose administration waits for the second step.</summary>
    public const string MissingClaim = "must_enable_two_factor";

    /// <summary>How long one has to type the code once the password was accepted.</summary>
    private static readonly TimeSpan TicketLife = TimeSpan.FromMinutes(5);

    /// <summary>Base32, without what looks alike.</summary>
    private const string Letters = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

    public enum Answer { Right, Wrong, TooMany }

    // ── Between the two steps ─────────────────────────────────────────────────

    private ITimeLimitedDataProtector Protector => protection.CreateProtector("Noise2Quite.SignIn.SecondStep").ToTimeLimitedDataProtector();

    /// <summary>Says that the first step was passed. It opens nothing alone, and ends with a change of password.</summary>
    public string TicketOf(AppUser user) => Protector.Protect($"{user.Id}|{SessionCheck.MarkOf(user)}", TicketLife);

    /// <summary>Null when the ticket is too old, or the account changed or was disabled since.</summary>
    public async Task<AppUser?> OwnerOfAsync(string ticket)
    {
        string[] parts;
        try { parts = Protector.Unprotect(ticket).Split('|'); }
        catch (CryptographicException) { return null; }

        var user = await users.FindByIdAsync(parts[0]);
        return user is { AccountStatus: AccountStatus.Active, TwoFactorEnabled: true } && SessionCheck.MarkOf(user) == parts[1] ? user : null;
    }

    // ── Codes ─────────────────────────────────────────────────────────────────

    /// <summary>A code of the application or, unless it is being set up, a recovery code, which is then used up.</summary>
    public async Task<Answer> CheckAsync(AppUser user, string typed, IPAddress? address)
    {
        if (!throttle.TryStartSecondStep(user.Id, address)) return Answer.TooMany;

        var code  = new string(typed.Where(char.IsLetterOrDigit).ToArray()).ToUpperInvariant();
        var right = code.Length == 6
            // A code stays valid for some time: whoever saw it typed must not be able to use it again.
            ? await users.VerifyTwoFactorTokenAsync(user, users.Options.Tokens.AuthenticatorTokenProvider, code) && throttle.FirstUse(user.Id, code)
            : user.TwoFactorEnabled && (await users.RedeemTwoFactorRecoveryCodeAsync(user, Kept(user, code))).Succeeded;
        if (!right) return Answer.Wrong;

        throttle.SecondStepSucceeded(user.Id, address);
        return Answer.Right;
    }

    public Task<int> CodesLeftAsync(AppUser user) => users.CountRecoveryCodesAsync(user);

    /// <summary>Replaces the recovery codes. Only their digests are kept: they are shown this once.</summary>
    public async Task<IReadOnlyList<string>> NewCodesAsync(AppUser user)
    {
        var codes = Enumerable.Range(0, RecoveryCodes).Select(_ => RandomNumberGenerator.GetString(Letters, 12)).ToList();
        await ((IUserTwoFactorRecoveryCodeStore<AppUser>)store).ReplaceCodesAsync(user, codes.Select(c => Kept(user, c)), CancellationToken.None);
        Must(await users.UpdateAsync(user));
        return codes.Select(c => $"{c[..4]}-{c[4..8]}-{c[8..]}").ToList();
    }

    private static string Kept(AppUser user, string code)
        => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes($"{user.Id}.{code}")));

    // ── On and off ────────────────────────────────────────────────────────────

    /// <summary>A new secret for the application. It counts only once <see cref="EnableAsync"/> is called.</summary>
    /// <remarks>Not ResetAuthenticatorKeyAsync, which would end the session of whoever is setting it up.</remarks>
    public async Task<(string Secret, string Uri)> BeginAsync(AppUser user)
    {
        var secret = users.GenerateNewAuthenticatorKey();
        await ((IUserAuthenticatorKeyStore<AppUser>)store).SetAuthenticatorKeyAsync(user, secret, CancellationToken.None);
        Must(await users.UpdateAsync(user));
        return (secret, $"otpauth://totp/Noise2Quite:{Uri.EscapeDataString(user.Email ?? user.UserName!)}?secret={secret}&issuer=Noise2Quite&digits=6&period=30");
    }

    /// <summary>The security stamp changes: the caller ends the other sessions.</summary>
    public async Task<IReadOnlyList<string>> EnableAsync(AppUser user)
    {
        Must(await users.SetTwoFactorEnabledAsync(user, true));
        return await NewCodesAsync(user);
    }

    /// <summary>The secret and the recovery codes are deleted. The security stamp changes here too.</summary>
    public async Task DisableAsync(AppUser user)
    {
        Must(await users.SetTwoFactorEnabledAsync(user, false));
        await db.UserTokens.Where(t => t.UserId == user.Id).ExecuteDeleteAsync();
        db.ChangeTracker.Entries<IdentityUserToken<string>>().ToList().ForEach(e => e.State = EntityState.Detached);
    }

    private static void Must(IdentityResult result)
    {
        if (!result.Succeeded) throw new InvalidOperationException(string.Join("; ", result.Errors.Select(e => e.Description)));
    }

    /// <summary>See <see cref="TwoFactorSettings.ResetFor"/>.</summary>
    public async Task ResetFromSettingsAsync(string? email, TokenService tokens, ILogger log)
    {
        if (string.IsNullOrWhiteSpace(email)) return;
        if (await users.FindByEmailAsync(email.Trim()) is not { TwoFactorEnabled: true } user) return;
        await DisableAsync(user);
        await tokens.RevokeAllAsync(user.Id);
        log.LogWarning("[Audit] Second step of {UserId} turned off by the setting TwoFactor:ResetFor. Remove it now.", user.Id);
    }
}

using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models.Auth;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Endpoints;

/// <summary>Authentication endpoints – registration, login, social login, token refresh.</summary>
public static class AuthEndpoints
{
    public static IEndpointRouteBuilder MapAuthEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/auth")
                       .WithTags("Auth")
                       .AllowAnonymous();

        group.MapPost("register",         Register).WithName("Register")
             .RequireRateLimiting(RateLimits.Sensitive);
        group.MapPost("login",            Login).WithName("Login")
             .RequireRateLimiting(RateLimits.Login);
        group.MapPost("two-factor",       SecondStep).WithName("SecondStep")
             .RequireRateLimiting(RateLimits.Login);
        group.MapPost("refresh",          Refresh).WithName("RefreshToken")
             .RequireRateLimiting(RateLimits.Login);
        group.MapPost("revoke",           Revoke).WithName("RevokeToken");
        group.MapPost("forgot-password",  ForgotPassword).WithName("ForgotPassword")
             .RequireRateLimiting(RateLimits.Sensitive);
        group.MapPost("reset-password",   ResetPassword).WithName("ResetPassword")
             .RequireRateLimiting(RateLimits.Sensitive);
        group.MapPost("exchange-code",    ExchangeCode).WithName("ExchangeCode")
             .RequireRateLimiting(RateLimits.Sensitive);

        group.MapGet("providers",           Providers).WithName("ExternalProviders");
        group.MapGet("external/{provider}", ExternalLogin).WithName("ExternalLogin");
        group.MapGet("external/callback",   ExternalCallback).WithName("ExternalCallback")
             .ExcludeFromDescription();  // Internal redirect, not a user-facing API

        return app;
    }

    // ── Register ──────────────────────────────────────────────────────────────

    private const string DuplicateAccountError =
        "An account with these credentials already exists or the credentials are not available.";

    private static async Task<IResult> Register(
        RegisterRequest req,
        UserManager<AppUser> userManager,
        TokenService tokenService,
        ILogger<Program> log)
    {
        // Check for duplicates without leaking which field collided —
        // distinct error messages here enable an enumeration oracle.
        var existingByEmail = await userManager.FindByEmailAsync(req.Email);
        var existingByName  = await userManager.FindByNameAsync(req.Username);
        if (existingByEmail is not null || existingByName is not null)
            return Results.Conflict(new { error = DuplicateAccountError });

        var user = new AppUser
        {
            UserName       = req.Username,
            Email          = req.Email,
            DisplayName    = req.DisplayName ?? req.Username,
            AccessLevelId  = 2,  // Member
            AccountStatus  = AccountStatus.Active,
            EmailConfirmed = false,
        };

        var result = await userManager.CreateAsync(user, req.Password);
        if (!result.Succeeded)
        {
            var errors = result.Errors.Select(e => e.Description).ToList();
            return Results.ValidationProblem(
                new Dictionary<string, string[]> { ["errors"] = errors.ToArray() });
        }

        log.LogInformation("[Auth] User {UserId} registered", user.Id);

        // Auto-login after registration
        user.LastLoginAt = DateTimeOffset.UtcNow;
        await userManager.UpdateAsync(user);

        var tokens = await tokenService.CreateTokenPairAsync(user);
        return Results.Created($"/api/user/profile", tokens);
    }

    // ── Login ─────────────────────────────────────────────────────────────────

    private static async Task<IResult> Login(
        LoginRequest req,
        HttpContext context,
        UserManager<AppUser> userManager,
        SignInThrottle throttle,
        TokenService tokenService,
        TwoFactor twoFactor,
        ILoggerFactory loggers)
    {
        var log = loggers.CreateLogger(AdminGuard.AuditCategory);

        // Find by email or username
        var user = req.EmailOrUsername.Contains('@')
            ? await userManager.FindByEmailAsync(req.EmailOrUsername)
            : await userManager.FindByNameAsync(req.EmailOrUsername);

        // Every refusal is the same 401 after the same work, so that neither the answer nor
        // its delay tells whether the account exists, is slowed down or is disabled.
        if (user?.PasswordHash is null || !throttle.TryStart(user.Id, context.Connection.RemoteIpAddress))
        {
            // The password is not verified here: spend the time a verification takes.
            _ = userManager.PasswordHasher.HashPassword(new AppUser(), req.Password);
            // What was typed is not written: it may be a password entered in the wrong field.
            log.LogWarning("[Auth] Login refused for {UserId}: {Reason}", user?.Id ?? "an unknown account",
                user is null ? "no such account" : user.PasswordHash is null ? "no password" : "too many failures");
            return Results.Unauthorized();
        }

        var right = await userManager.CheckPasswordAsync(user, req.Password);
        if (!right || user.AccountStatus != AccountStatus.Active)
        {
            log.LogWarning("[Auth] Login refused for {UserId}: {Reason}, account {Status}",
                user.Id, right ? "right password" : "wrong password", user.AccountStatus);
            return Results.Unauthorized();
        }
        throttle.Succeeded(user.Id, context.Connection.RemoteIpAddress);
        if (user.TwoFactorEnabled) return Results.Ok(new TwoFactorNeeded(twoFactor.TicketOf(user)));

        user.LastLoginAt = DateTimeOffset.UtcNow;
        await userManager.UpdateAsync(user);

        log.LogInformation("[Auth] User {UserId} logged in", user.Id);

        var tokens = await tokenService.CreateTokenPairAsync(user);
        return Results.Ok(tokens);
    }

    // ── Second step ───────────────────────────────────────────────────────────

    private static async Task<IResult> SecondStep(
        SecondStepRequest req,
        HttpContext context,
        UserManager<AppUser> userManager,
        TwoFactor twoFactor,
        TokenService tokenService,
        ILoggerFactory loggers)
    {
        var log = loggers.CreateLogger(AdminGuard.AuditCategory);
        if (await twoFactor.OwnerOfAsync(req.Ticket) is not { } user) return Results.Unauthorized();   // begin again

        var answer = await twoFactor.CheckAsync(user, req.Code, context.Connection.RemoteIpAddress);
        if (answer != TwoFactor.Answer.Right)
        {
            // The password was right: somebody may have it who should not.
            log.LogWarning("[Auth] Second step refused for {UserId}: {Reason}", user.Id, answer);
            return UserEndpoints.CodeRefused(answer);
        }

        user.LastLoginAt = DateTimeOffset.UtcNow;
        await userManager.UpdateAsync(user);
        log.LogInformation("[Auth] User {UserId} logged in with a second step", user.Id);
        return Results.Ok(await tokenService.CreateTokenPairAsync(user));
    }

    // ── Refresh ───────────────────────────────────────────────────────────────

    private static async Task<IResult> Refresh(
        RefreshRequest req,
        TokenService tokenService,
        PointsDataService points)
    {
        var result = await tokenService.RefreshAsync(req.RefreshToken);
        if (result is null) return Results.Unauthorized();
        // An open page renews its token before it expires: its temporary points stay.
        points.KeepTemporary(new JwtSecurityTokenHandler().ReadJwtToken(result.AccessToken).Subject);
        return Results.Ok(result);
    }

    // ── Revoke (logout) ───────────────────────────────────────────────────────

    private static async Task<IResult> Revoke(
        RefreshRequest req,
        TokenService tokenService,
        PointsDataService points)
    {
        if (await tokenService.RevokeAsync(req.RefreshToken) is { } user) points.EndTemporary(user);
        return Results.NoContent();
    }

    // ── Forgot password ───────────────────────────────────────────────────────

    /// <summary>The same for every address, known or not.</summary>
    private const string NoMail = "Passwords cannot be reset by email on this server.";

    internal static IResult MailUnavailable => Results.Json(new { error = NoMail }, statusCode: StatusCodes.Status503ServiceUnavailable);

    private static async Task<IResult> ForgotPassword(
        ForgotPasswordRequest req,
        UserManager<AppUser> userManager,
        PasswordResetMailer mailer)
    {
        if (!mailer.Enabled) return MailUnavailable;

        var user = await userManager.FindByEmailAsync(req.Email);
        if (user is { AccountStatus: AccountStatus.Active }) await mailer.RequestAsync(userManager, user);

        // The same answer for an unknown address, so as not to tell which accounts exist.
        return Results.Ok(new { message = "If an account with that email exists, a reset link has been sent." });
    }

    // ── Reset password ────────────────────────────────────────────────────────

    private static async Task<IResult> ResetPassword(
        ResetPasswordRequest req,
        HttpContext context,
        UserManager<AppUser> userManager,
        SignInThrottle throttle,
        TokenService tokenService)
    {
        // An unknown address gets the answer of a wrong token.
        var user   = await userManager.FindByEmailAsync(req.Email);
        var result = user is null
            ? IdentityResult.Failed(userManager.ErrorDescriber.InvalidToken())
            : await userManager.ResetPasswordAsync(user, req.Token, req.NewPassword);
        if (!result.Succeeded)
        {
            var errors = result.Errors.Select(e => e.Description).ToList();
            return Results.ValidationProblem(
                new Dictionary<string, string[]> { ["errors"] = errors.ToArray() });
        }

        await PasswordChange.DoneAsync(userManager, user!);
        // The link came by email: the address is theirs. Whoever was signed in before is not trusted.
        if (!user!.EmailConfirmed)
        {
            // Until now anyone could have opened this account with their own external login.
            foreach (var login in await userManager.GetLoginsAsync(user))
                await userManager.RemoveLoginAsync(user, login.LoginProvider, login.ProviderKey);
            user.EmailConfirmed = true;
            await userManager.UpdateAsync(user);
        }
        await tokenService.RevokeAllAsync(user.Id);
        throttle.Succeeded(user.Id, context.Connection.RemoteIpAddress);   // they can sign in at once
        return Results.Ok(new { message = "Password has been reset." });
    }

    /// <summary>Claim set by the providers that say whether they verified the address.</summary>
    public const string EmailVerifiedClaim = "email_verified";

    // ── External login (redirect to provider) ─────────────────────────────────

    private static readonly string[] Schemes = ["Google", "Facebook", "Twitter"];

    /// <summary>Those that can be used here: the site shows no button that leads nowhere.</summary>
    private static async Task<IResult> Providers(IAuthenticationSchemeProvider schemes)
    {
        var usable = new List<string>();
        foreach (var name in Schemes) if (await schemes.GetSchemeAsync(name) is not null) usable.Add(name.ToLowerInvariant());
        return Results.Ok(usable);
    }

    /// <summary>
    /// What is kept of a sign-in code. It holds the challenge of the browser that asked, whose secret comes
    /// with the code: a link sent by somebody else cannot open their account in this browser.
    /// </summary>
    private static string KeptCode(string code, string challenge)
        => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes($"{code}.{challenge}")));

    private const string ChallengeItem = "challenge";
    private const int    ChallengeSize = 43;   // SHA-256 in base64url

    private static async Task<IResult> ExternalLogin(
        string provider,
        string? challenge,
        IAuthenticationSchemeProvider schemes,
        IOptions<ExternalAuthSettings> extSettings)
    {
        var scheme = Schemes.FirstOrDefault(s => s.Equals(provider, StringComparison.OrdinalIgnoreCase));

        // Only the providers with a client id are registered.
        if (scheme is null || await schemes.GetSchemeAsync(scheme) is null)
            return BackToLogin(extSettings, "error=provider_unavailable");
        if (challenge is not { Length: ChallengeSize })
            return BackToLogin(extSettings, "error=external_login_failed");

        var properties = new AuthenticationProperties
        {
            // Relative: the Host header is written by the client.
            RedirectUri = "/api/auth/external/callback",
            Items       = { ["LoginProvider"] = scheme, [ChallengeItem] = challenge },
        };

        return Results.Challenge(properties, [scheme]);
    }

    private static IResult BackToLogin(IOptions<ExternalAuthSettings> settings, string query)
        => Results.Redirect($"{settings.Value.FrontendBaseUrl}/#/auth/callback?{query}");

    // ── External callback (from OAuth provider) ───────────────────────────────

    private static async Task<IResult> ExternalCallback(
        HttpContext ctx,
        UserManager<AppUser> userManager,
        SignInManager<AppUser> signInManager,
        AppDbContext db,
        IOptions<ExternalAuthSettings> extSettings,
        ILogger<Program> log)
    {
        var info = await signInManager.GetExternalLoginInfoAsync();
        // Its cookie has served: nobody must be able to come back here with it.
        await ctx.SignOutAsync(IdentityConstants.ExternalScheme);
        if (info?.AuthenticationProperties?.Items.TryGetValue(ChallengeItem, out var challenge) is not true || challenge is null)
        {
            log.LogWarning("[Auth] External login without information");
            return BackToLogin(extSettings, "error=external_login_failed");
        }

        var provider    = info.LoginProvider;
        var providerKey = info.ProviderKey;
        var email       = info.Principal.FindFirstValue(ClaimTypes.Email);
        var name        = info.Principal.FindFirstValue(ClaimTypes.Name);
        // Only Google says it. Without it, the address may belong to someone else.
        var emailVerified = string.Equals(info.Principal.FindFirstValue(EmailVerifiedClaim), "true", StringComparison.OrdinalIgnoreCase);

        // 1. Check if this external login is already linked to a user
        var user = await userManager.FindByLoginAsync(provider, providerKey);

        if (user is null && email is not null)
        {
            // 2. Check if a user with this email already exists
            user = await userManager.FindByEmailAsync(email);

            if (user is not null)
            {
                // Both sides must have proved that they own the address. Otherwise a stranger could
                // enter this account, or could have registered the address before its owner did.
                if (!emailVerified || !user.EmailConfirmed)
                {
                    log.LogWarning("[Auth] {Provider} not linked to {UserId}: address not verified on both sides", provider, user.Id);
                    return BackToLogin(extSettings, "error=email_already_used");
                }
                if (!(await userManager.AddLoginAsync(user, info)).Succeeded)
                    return BackToLogin(extSettings, "error=external_login_failed");
                log.LogInformation("[Auth] Linked {Provider} to {UserId}", provider, user.Id);
            }
        }

        if (user is null)
        {
            // An account needs an address. Facebook and X do not always have one, and one may refuse to give it.
            if (string.IsNullOrWhiteSpace(email)) return BackToLogin(extSettings, "error=email_missing");

            // 3. Create new user from external login. An address may hold signs that a username may not.
            var username = string.Concat(email.Split('@')[0].Where(c => char.IsAsciiLetterOrDigit(c) || "-._+".Contains(c)));
            if (username.Length < 3) username = $"{provider}_{username}";

            // Ensure username uniqueness
            var baseUsername = username;
            var counter = 1;
            while (await userManager.FindByNameAsync(username) is not null)
                username = $"{baseUsername}{counter++}";

            user = new AppUser
            {
                UserName       = username,
                Email          = email,
                EmailConfirmed = emailVerified,
                DisplayName    = name ?? username,
                AccessLevelId  = 2,     // Member
                AccountStatus  = AccountStatus.Active,
                AvatarUrl      = info.Principal.FindFirstValue("picture"),
            };

            var createResult = await userManager.CreateAsync(user);
            if (!createResult.Succeeded)
            {
                log.LogError("[Auth] Failed to create external user: {Errors}",
                    string.Join(", ", createResult.Errors.Select(e => e.Description)));
                return BackToLogin(extSettings, "error=account_creation_failed");
            }

            await userManager.AddLoginAsync(user, info);
            log.LogInformation("[Auth] Created new user {UserId} from {Provider}", user.Id, provider);
        }

        if (user.AccountStatus != AccountStatus.Active)
        {
            return BackToLogin(extSettings, "error=account_disabled");
        }

        // Update last login
        user.LastLoginAt = DateTimeOffset.UtcNow;
        await userManager.UpdateAsync(user);

        // Generate a temporary one-time code
        var code = Guid.NewGuid().ToString("N") + Guid.NewGuid().ToString("N");
        db.ExternalAuthCodes.Add(new ExternalAuthCode
        {
            Code      = KeptCode(code, challenge),
            UserId    = user.Id,
            ExpiresAt = DateTimeOffset.UtcNow.AddMinutes(5),
        });
        await db.SaveChangesAsync();

        // Redirect to Angular with the code
        return BackToLogin(extSettings, $"code={code}");
    }

    // ── Exchange code for tokens ──────────────────────────────────────────────

    private static async Task<IResult> ExchangeCode(
        ExchangeCodeRequest req,
        AppDbContext db,
        UserManager<AppUser> userManager,
        TokenService tokenService,
        TwoFactor twoFactor,
        ILoggerFactory loggers)
    {
        var challenge = WebEncoders.Base64UrlEncode(SHA256.HashData(Encoding.UTF8.GetBytes(req.Verifier)));
        var kept      = KeptCode(req.Code, challenge);
        var authCode  = await db.ExternalAuthCodes.AsNoTracking()
            .FirstOrDefaultAsync(c => c.Code == kept && !c.IsUsed);

        if (authCode is null || authCode.ExpiresAt < DateTimeOffset.UtcNow)
            return Results.Unauthorized();

        // In one statement, so that only one of two simultaneous requests gets the tokens.
        var taken = await db.ExternalAuthCodes
            .Where(c => c.Id == authCode.Id && !c.IsUsed)
            .ExecuteUpdateAsync(c => c.SetProperty(x => x.IsUsed, true));
        if (taken == 0) return Results.Unauthorized();

        var user = await userManager.FindByIdAsync(authCode.UserId);
        if (user is null || user.AccountStatus != AccountStatus.Active)
            return Results.Unauthorized();
        if (user.TwoFactorEnabled) return Results.Ok(new TwoFactorNeeded(twoFactor.TicketOf(user)));

        loggers.CreateLogger(AdminGuard.AuditCategory).LogInformation("[Auth] User {UserId} logged in with an external account", user.Id);
        var tokens = await tokenService.CreateTokenPairAsync(user);
        return Results.Ok(tokens);
    }
}


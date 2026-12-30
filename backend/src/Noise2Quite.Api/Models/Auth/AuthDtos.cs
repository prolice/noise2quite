using System.ComponentModel.DataAnnotations;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Models.Auth;

// ── Registration ──────────────────────────────────────────────────────────────

public sealed record RegisterRequest
{
    [Required, EmailAddress, MaxLength(256)]
    public string Email { get; init; } = string.Empty;

    /// <summary>Without "@": it could otherwise be the address of somebody else.</summary>
    [Required, MinLength(3), MaxLength(64), RegularExpression("[^@]*", ErrorMessage = "A username cannot contain the sign @.")]
    public string Username { get; init; } = string.Empty;

    [Required, MinLength(PasswordRules.MinLength), MaxLength(128)]
    public string Password { get; init; } = string.Empty;

    [MaxLength(128)]
    public string? DisplayName { get; init; }
}

// ── Login ─────────────────────────────────────────────────────────────────────

public sealed record LoginRequest
{
    [Required, MaxLength(256)]
    public string EmailOrUsername { get; init; } = string.Empty;

    [Required, MaxLength(1024)]
    public string Password { get; init; } = string.Empty;
}

// ── Token response ────────────────────────────────────────────────────────────

public sealed record TokenResponse(
    string AccessToken,
    string RefreshToken,
    DateTimeOffset ExpiresAt
);

/// <summary>Instead of the tokens: the first step was passed, the code comes next.</summary>
public sealed record TwoFactorNeeded(string TwoFactorTicket);

public sealed record SecondStepRequest
{
    [Required, MaxLength(2048)]
    public string Ticket { get; init; } = string.Empty;

    [Required, MaxLength(32)]
    public string Code { get; init; } = string.Empty;
}

// ── Second step of the sign-in ────────────────────────────────────────────────

/// <param name="Required">An administrator who has none gets nothing of the administration.</param>
public sealed record TwoFactorState(bool Enabled, bool Required, int RecoveryCodesLeft);

public sealed record TwoFactorBegin
{
    /// <summary>The password; empty for an account that has none.</summary>
    [MaxLength(1024)]
    public string Password { get; init; } = string.Empty;
}

public sealed record TwoFactorSetup(string Secret, string Uri);

public sealed record TwoFactorCode
{
    [Required, MaxLength(32)]
    public string Code { get; init; } = string.Empty;
}

/// <param name="Tokens">The other sessions have ended; this browser goes on with these.</param>
public sealed record TwoFactorEnabled(IReadOnlyList<string> RecoveryCodes, TokenResponse Tokens);

public sealed record NewRecoveryCodes(IReadOnlyList<string> RecoveryCodes);

// ── Refresh ───────────────────────────────────────────────────────────────────

public sealed record RefreshRequest
{
    [Required]
    public string RefreshToken { get; init; } = string.Empty;
}

// ── Exchange external auth code ───────────────────────────────────────────────

public sealed record ExchangeCodeRequest
{
    [Required]
    public string Code { get; init; } = string.Empty;

    /// <summary>The secret whose SHA-256 the browser gave when it left for the provider.</summary>
    [Required, MaxLength(128)]
    public string Verifier { get; init; } = string.Empty;
}

// ── Change password ───────────────────────────────────────────────────────────

public sealed record ChangePasswordRequest
{
    [Required]
    public string CurrentPassword { get; init; } = string.Empty;

    [Required, MinLength(PasswordRules.MinLength), MaxLength(128)]
    public string NewPassword { get; init; } = string.Empty;
}

// ── Delete the account ────────────────────────────────────────────────────────

public sealed record DeleteAccountRequest
{
    /// <summary>The password; the e-mail address for an account that has none.</summary>
    [Required, MaxLength(1024)]
    public string Confirmation { get; init; } = string.Empty;
}

// ── Forgot / Reset password ───────────────────────────────────────────────────

public sealed record ForgotPasswordRequest
{
    [Required, EmailAddress]
    public string Email { get; init; } = string.Empty;
}

public sealed record ResetPasswordRequest
{
    [Required, EmailAddress]
    public string Email { get; init; } = string.Empty;

    [Required]
    public string Token { get; init; } = string.Empty;

    [Required, MinLength(PasswordRules.MinLength), MaxLength(128)]
    public string NewPassword { get; init; } = string.Empty;
}

// ── User profile response ─────────────────────────────────────────────────────

public sealed record UserProfileDto(
    string Id,
    string Username,
    string Email,
    string? FirstName,
    string? LastName,
    string? DisplayName,
    string? Phone,
    string? AvatarUrl,
    string? PreferredLanguage,
    string? TimeZone,
    string? Theme,
    string AccountStatus,
    string AccessLevel,
    int    AccessLevelId,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    DateTimeOffset? LastLoginAt,
    IReadOnlyList<string> Permissions,
    IReadOnlyList<ExternalProviderDto> ExternalProviders,
    bool HasPassword
);

public sealed record ExternalProviderDto(string Provider, string ProviderKey);

// ── Update profile ────────────────────────────────────────────────────────────

public sealed record UpdateProfileRequest
{
    [MaxLength(64)]
    public string? FirstName { get; init; }

    [MaxLength(64)]
    public string? LastName { get; init; }

    [MaxLength(128)]
    public string? DisplayName { get; init; }

    [MaxLength(20)]
    public string? Phone { get; init; }

    [MaxLength(512)]
    public string? AvatarUrl { get; init; }

    [MaxLength(10)]
    public string? PreferredLanguage { get; init; }

    [MaxLength(64)]
    public string? TimeZone { get; init; }

    [MaxLength(32)]
    public string? Theme { get; init; }
}

// ── Preferences ───────────────────────────────────────────────────────────────

public sealed record PreferenceDto(string Key, string JsonValue);

public sealed record SavePreferencesRequest
{
    [Required]
    public IReadOnlyList<PreferenceDto> Preferences { get; init; } = [];
}

// ── Saved VNPs ────────────────────────────────────────────────────────────────

public sealed record SavedVnpDto(int Id, string VnpId, string? Name, string? DataJson, DateTimeOffset CreatedAt);

public sealed record SaveVnpRequest
{
    [Required, MaxLength(128)]
    public string VnpId { get; init; } = string.Empty;

    [MaxLength(256)]
    public string? Name { get; init; }

    public string? DataJson { get; init; }
}


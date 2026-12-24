using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models.Auth;

namespace Noise2Quite.Api.Services.Identity;

/// <summary>
/// Generates and validates JWT access tokens and refresh tokens.
/// Refresh tokens are stored as SHA-256 hashes in the database.
/// </summary>
public sealed class TokenService
{
    private readonly JwtSettings   _jwt;
    private readonly AppDbContext   _db;
    private readonly ILogger<TokenService> _log;
    private readonly PermissionService _permissions;

    public TokenService(
        IOptions<JwtSettings> jwt,
        AppDbContext db,
        PermissionService permissions,
        ILogger<TokenService> log)
    {
        _jwt         = jwt.Value;
        _db          = db;
        _permissions = permissions;
        _log         = log;
    }

    /// <summary>Creates an access token + refresh token pair for the given user.</summary>
    public async Task<TokenResponse> CreateTokenPairAsync(AppUser user, string? deviceInfo = null)
    {
        var effectivePermissions = await _permissions.GetEffectivePermissionsAsync(user.Id);
        var accessLevel = await _db.AccessLevels.FindAsync(user.AccessLevelId);

        var accessToken = GenerateAccessToken(user, accessLevel?.Name ?? "Member", effectivePermissions,
            await _permissions.MustChangePasswordAsync(user.Id));
        var (refreshTokenRaw, refreshTokenHash) = GenerateRefreshToken();

        var refreshEntity = new RefreshToken
        {
            UserId     = user.Id,
            TokenHash  = refreshTokenHash,
            ExpiresAt  = DateTimeOffset.UtcNow.AddDays(_jwt.RefreshTokenExpirationDays),
            DeviceInfo = deviceInfo,
        };
        _db.RefreshTokens.Add(refreshEntity);
        await _db.SaveChangesAsync();

        var expiresAt = DateTimeOffset.UtcNow.AddMinutes(_jwt.AccessTokenExpirationMin);

        return new TokenResponse(accessToken, refreshTokenRaw, expiresAt);
    }

    /// <summary>
    /// Validates a refresh token, rotates it, and returns a new pair.
    ///
    /// Implements reuse detection (OWASP refresh-token rotation best-practice):
    /// if a presented token has already been revoked, we treat that as evidence
    /// that the token was stolen — the legitimate client has presumably
    /// progressed to its replacement — and revoke the entire descendant chain
    /// of that token. This forces re-authentication for whoever now holds an
    /// active token in the family and bounds the damage of a leak.
    ///
    /// Atomicity: the whole exchange runs inside a serializable transaction so
    /// two concurrent callers presenting the same raw token cannot both succeed.
    /// </summary>
    public async Task<TokenResponse?> RefreshAsync(string rawRefreshToken, string? deviceInfo = null)
    {
        var hash = HashToken(rawRefreshToken);

        await using var tx = await _db.Database.BeginTransactionAsync(
            System.Data.IsolationLevel.Serializable);

        var stored = await _db.RefreshTokens
            .Include(rt => rt.User)
            .ThenInclude(u => u.AccessLevel)
            .FirstOrDefaultAsync(rt => rt.TokenHash == hash);

        if (stored is null)
        {
            _log.LogWarning("[Token] Refresh token not found (potential probe)");
            await tx.CommitAsync();
            return null;
        }

        if (stored.RevokedAt is not null)
        {
            // The token was already rotated or explicitly revoked. A second
            // presentation means either (a) replay of an old token by the
            // legitimate client (rare; usually network retry), or (b) the
            // token was stolen and is now being used after the real client
            // has moved on. We can't distinguish them, so revoke the whole
            // descendant chain — the legitimate user will re-login once.
            await RevokeDescendantsAsync(stored.Id);
            await _db.SaveChangesAsync();
            await tx.CommitAsync();
            _log.LogWarning(
                "[Token] Reused refresh token presented for user {UserId} — descendants revoked",
                stored.UserId);
            return null;
        }

        if (stored.ExpiresAt <= DateTimeOffset.UtcNow)
        {
            _log.LogInformation("[Token] Refresh token expired for user {UserId}", stored.UserId);
            await tx.CommitAsync();
            return null;
        }

        if (stored.User.AccountStatus != AccountStatus.Active)
        {
            _log.LogWarning("[Token] User {UserId} account is not active", stored.UserId);
            await tx.CommitAsync();
            return null;
        }

        // Mark as revoked atomically with the new pair issuance.
        stored.RevokedAt = DateTimeOffset.UtcNow;

        // Create new pair (also persists the new RefreshToken row)
        var result = await CreateTokenPairAsync(stored.User, deviceInfo);

        // Link old to new for family-revocation walks
        var newHash = HashToken(result.RefreshToken);
        var newEntity = await _db.RefreshTokens.FirstOrDefaultAsync(rt => rt.TokenHash == newHash);
        if (newEntity is not null)
            stored.ReplacedByTokenId = newEntity.Id;

        await _db.SaveChangesAsync();
        await tx.CommitAsync();

        return result;
    }

    /// <summary>
    /// Revokes every token that descends from <paramref name="rootId"/> via the
    /// <see cref="RefreshToken.ReplacedByTokenId"/> chain. Used when reuse of an
    /// already-revoked token is detected.
    /// </summary>
    private async Task RevokeDescendantsAsync(int rootId)
    {
        var now = DateTimeOffset.UtcNow;
        // Bounded walk: a refresh chain is at most 7 (RefreshTokenExpirationDays)
        // × 96 (refreshes-per-day-at-15-min-cadence) = ~670 hops in the worst case.
        // We hard-cap to 10 000 as a defence-in-depth measure.
        var cursor = rootId;
        for (var i = 0; i < 10_000; i++)
        {
            var node = await _db.RefreshTokens.FirstOrDefaultAsync(rt => rt.Id == cursor);
            if (node is null) break;
            if (node.RevokedAt is null) node.RevokedAt = now;
            if (node.ReplacedByTokenId is null) break;
            cursor = node.ReplacedByTokenId.Value;
        }
    }

    /// <summary>Revokes a refresh token (logout). Returns its user, null when it was not valid.</summary>
    public async Task<string?> RevokeAsync(string rawRefreshToken)
    {
        var hash = HashToken(rawRefreshToken);
        var stored = await _db.RefreshTokens.FirstOrDefaultAsync(rt => rt.TokenHash == hash);
        if (stored is null || stored.RevokedAt is not null) return null;

        stored.RevokedAt = DateTimeOffset.UtcNow;
        await _db.SaveChangesAsync();
        return stored.UserId;
    }

    /// <summary>Ends every session of a user. The access tokens already given last a few minutes more.</summary>
    public Task RevokeAllAsync(string userId)
        => _db.RefreshTokens.Where(rt => rt.UserId == userId && rt.RevokedAt == null)
            .ExecuteUpdateAsync(rt => rt.SetProperty(x => x.RevokedAt, DateTimeOffset.UtcNow));

    // ── Private helpers ───────────────────────────────────────────────────────

    private string GenerateAccessToken(AppUser user, string accessLevel, IReadOnlyList<string> permissions, bool mustChangePassword)
    {
        var key = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(_jwt.SecretKey));
        var creds = new SigningCredentials(key, SecurityAlgorithms.HmacSha256);

        var claims = new List<Claim>
        {
            new(JwtRegisteredClaimNames.Sub,   user.Id),
            new(JwtRegisteredClaimNames.Email, user.Email ?? string.Empty),
            new(JwtRegisteredClaimNames.Jti,   Guid.NewGuid().ToString()),
            new("username",      user.UserName ?? string.Empty),
            new("display_name",  user.DisplayName ?? user.UserName ?? string.Empty),
            new("avatar_url",    user.AvatarUrl ?? string.Empty),
            new("access_level",  accessLevel),
        };

        // Embed permissions as individual claims
        foreach (var p in permissions)
            claims.Add(new Claim("permission", p));

        if (mustChangePassword) claims.Add(new Claim(PasswordChange.ClaimType, "true"));

        var token = new JwtSecurityToken(
            issuer:   _jwt.Issuer,
            audience: _jwt.Audience,
            claims:   claims,
            notBefore: DateTime.UtcNow,
            expires:   DateTime.UtcNow.AddMinutes(_jwt.AccessTokenExpirationMin),
            signingCredentials: creds
        );

        return new JwtSecurityTokenHandler().WriteToken(token);
    }

    private static (string Raw, string Hash) GenerateRefreshToken()
    {
        var bytes = RandomNumberGenerator.GetBytes(64);
        var raw   = Convert.ToBase64String(bytes);
        return (raw, HashToken(raw));
    }

    private static string HashToken(string token)
    {
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(token));
        return Convert.ToBase64String(bytes);
    }
}


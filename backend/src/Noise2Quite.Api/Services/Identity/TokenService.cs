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

        var accessToken = GenerateAccessToken(user, accessLevel?.Name ?? "Member", effectivePermissions);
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

    /// <summary>Validates a refresh token, rotates it, and returns a new pair.</summary>
    public async Task<TokenResponse?> RefreshAsync(string rawRefreshToken, string? deviceInfo = null)
    {
        var hash = HashToken(rawRefreshToken);

        var stored = await _db.RefreshTokens
            .Include(rt => rt.User)
            .ThenInclude(u => u.AccessLevel)
            .FirstOrDefaultAsync(rt => rt.TokenHash == hash);

        if (stored is null || !stored.IsActive)
        {
            _log.LogWarning("[Token] Refresh token not found or inactive");
            return null;
        }

        if (stored.User.AccountStatus != AccountStatus.Active)
        {
            _log.LogWarning("[Token] User {UserId} account is not active", stored.UserId);
            return null;
        }

        // Revoke old token
        stored.RevokedAt = DateTimeOffset.UtcNow;

        // Create new pair
        var result = await CreateTokenPairAsync(stored.User, deviceInfo);

        // Link old to new
        var newHash = HashToken(result.RefreshToken);
        var newEntity = await _db.RefreshTokens.FirstOrDefaultAsync(rt => rt.TokenHash == newHash);
        if (newEntity is not null)
            stored.ReplacedByTokenId = newEntity.Id;

        await _db.SaveChangesAsync();

        return result;
    }

    /// <summary>Revokes a refresh token (logout).</summary>
    public async Task<bool> RevokeAsync(string rawRefreshToken)
    {
        var hash = HashToken(rawRefreshToken);
        var stored = await _db.RefreshTokens.FirstOrDefaultAsync(rt => rt.TokenHash == hash);
        if (stored is null || stored.RevokedAt is not null) return false;

        stored.RevokedAt = DateTimeOffset.UtcNow;
        await _db.SaveChangesAsync();
        return true;
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    private string GenerateAccessToken(AppUser user, string accessLevel, IReadOnlyList<string> permissions)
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


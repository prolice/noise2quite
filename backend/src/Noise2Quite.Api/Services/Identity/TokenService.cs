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
    private readonly SessionCheck _sessions;

    /// <summary>
    /// A browser that lost the answer (page reloaded, connection cut) presents its old token again:
    /// for this long, that is no theft as long as the replacement was not used either.
    /// </summary>
    private static readonly TimeSpan LostAnswer = TimeSpan.FromSeconds(60);

    /// <summary>With less than this left, a session is over: an access token would be of no use.</summary>
    private static readonly TimeSpan TooShort = TimeSpan.FromSeconds(5);

    public TokenService(
        IOptions<JwtSettings> jwt,
        AppDbContext db,
        PermissionService permissions,
        SessionCheck sessions,
        ILogger<TokenService> log)
    {
        _jwt         = jwt.Value;
        _db          = db;
        _permissions = permissions;
        _sessions    = sessions;
        _log         = log;
    }

    /// <summary>Creates an access token + refresh token pair for a user who just proved who they are: a new session.</summary>
    public Task<TokenResponse> CreateTokenPairAsync(AppUser user, string? deviceInfo = null)
        => CreateTokenPairAsync(user, DateTimeOffset.UtcNow.AddHours(_jwt.SessionHours), deviceInfo);

    private async Task<TokenResponse> CreateTokenPairAsync(AppUser user, DateTimeOffset sessionEnd, string? deviceInfo)
    {
        // No token outlives the session.
        var expiresAt = DateTimeOffset.UtcNow.AddMinutes(_jwt.AccessTokenExpirationMin);
        if (sessionEnd < expiresAt) expiresAt = sessionEnd;

        var effectivePermissions = await _permissions.GetEffectivePermissionsAsync(user.Id);
        var accessLevel = await _db.AccessLevels.FindAsync(user.AccessLevelId);

        var accessToken = GenerateAccessToken(user, expiresAt, accessLevel?.Name ?? "Member", effectivePermissions,
            await _permissions.MustChangePasswordAsync(user.Id), await _permissions.MustEnableTwoFactorAsync(user.Id));
        var (refreshTokenRaw, refreshTokenHash) = GenerateRefreshToken();

        var refreshEntity = new RefreshToken
        {
            UserId     = user.Id,
            TokenHash  = refreshTokenHash,
            ExpiresAt  = sessionEnd,
            DeviceInfo = deviceInfo,
        };
        _db.RefreshTokens.Add(refreshEntity);
        await _db.SaveChangesAsync();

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

        // Null for a token in use, and for one whose reuse is suspect.
        var unused = stored.RevokedAt is { } at && DateTimeOffset.UtcNow - at < LostAnswer
            ? await _db.RefreshTokens.FirstOrDefaultAsync(rt => rt.Id == stored.ReplacedByTokenId && rt.RevokedAt == null)
            : null;

        if (stored.RevokedAt is not null && unused is null)
        {
            // The token was rotated a while ago, its replacement was used, or it was
            // explicitly revoked: it may be stolen, so revoke the whole descendant
            // chain — the legitimate user will re-login once.
            await RevokeDescendantsAsync(stored.Id);
            await _db.SaveChangesAsync();
            await tx.CommitAsync();
            _log.LogWarning(
                "[Token] Reused refresh token presented for user {UserId} — descendants revoked",
                stored.UserId);
            return null;
        }

        // The session keeps its end. Those opened when it was seven days end sooner.
        var now        = DateTimeOffset.UtcNow;
        var latest     = now.AddHours(_jwt.SessionHours);
        var sessionEnd = stored.ExpiresAt < latest ? stored.ExpiresAt : latest;
        if (sessionEnd <= now.Add(TooShort))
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
        stored.RevokedAt ??= DateTimeOffset.UtcNow;
        if (unused is not null) unused.RevokedAt = DateTimeOffset.UtcNow;

        // Create new pair (also persists the new RefreshToken row)
        var result = await CreateTokenPairAsync(stored.User, sessionEnd, deviceInfo);

        // Link old to new for family-revocation walks
        var newHash = HashToken(result.RefreshToken);
        var newEntity = await _db.RefreshTokens.FirstOrDefaultAsync(rt => rt.TokenHash == newHash);
        if (newEntity is not null)
        {
            stored.ReplacedByTokenId = newEntity.Id;
            if (unused is not null) unused.ReplacedByTokenId = newEntity.Id;
        }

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
        // Bounded walk: a session of 12 hours (SessionHours) renewed every 15 minutes is about 50 hops.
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

    /// <summary>
    /// Ends every session of a user. Call it once the new security stamp or status is saved:
    /// the access tokens already given are then refused too (<see cref="SessionCheck"/>).
    /// </summary>
    public async Task RevokeAllAsync(string userId)
    {
        await _db.RefreshTokens.Where(rt => rt.UserId == userId && rt.RevokedAt == null)
            .ExecuteUpdateAsync(rt => rt.SetProperty(x => x.RevokedAt, DateTimeOffset.UtcNow));
        _sessions.Forget(userId);
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    private string GenerateAccessToken(AppUser user, DateTimeOffset expiresAt, string accessLevel, IReadOnlyList<string> permissions, bool mustChangePassword, bool mustEnableTwoFactor)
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
            new(SessionCheck.ClaimType, SessionCheck.MarkOf(user)),
        };

        // Embed permissions as individual claims
        foreach (var p in permissions)
            claims.Add(new Claim("permission", p));

        if (mustChangePassword) claims.Add(new Claim(PasswordChange.ClaimType, "true"));
        if (mustEnableTwoFactor) claims.Add(new Claim(TwoFactor.MissingClaim, "true"));

        var token = new JwtSecurityToken(
            issuer:   _jwt.Issuer,
            audience: _jwt.Audience,
            claims:   claims,
            notBefore: DateTime.UtcNow,
            expires:   expiresAt.UtcDateTime,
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


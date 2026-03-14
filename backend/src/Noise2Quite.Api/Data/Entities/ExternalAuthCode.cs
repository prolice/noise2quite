namespace Noise2Quite.Api.Data.Entities;

/// <summary>
/// Temporary one-time code used during external OAuth login flow.
/// Exchanged for a JWT token pair after the provider redirect.
/// </summary>
public sealed class ExternalAuthCode
{
    public int    Id     { get; set; }
    public string Code   { get; set; } = string.Empty;
    public string UserId { get; set; } = string.Empty;
    public DateTimeOffset CreatedAt  { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset ExpiresAt  { get; set; }
    public bool   IsUsed { get; set; }
}


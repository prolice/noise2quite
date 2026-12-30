namespace Noise2Quite.Api.Models.Auth;

/// <summary>JWT configuration options bound from appsettings.json:Jwt.</summary>
public sealed class JwtSettings
{
    public const string Section = "Jwt";

    public string SecretKey                  { get; set; } = string.Empty;
    public string Issuer                     { get; set; } = "Noise2Quite";
    public string Audience                   { get; set; } = "Noise2Quite.SPA";
    public int    AccessTokenExpirationMin   { get; set; } = 15;

    /// <summary>A session ends this long after the sign-in, used or not: renewing the tokens does not make it longer.</summary>
    public int    SessionHours               { get; set; } = 12;
}


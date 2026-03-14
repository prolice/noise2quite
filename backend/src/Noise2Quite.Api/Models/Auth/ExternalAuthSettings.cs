namespace Noise2Quite.Api.Models.Auth;

/// <summary>External OAuth provider configuration bound from appsettings.json:ExternalAuth.</summary>
public sealed class ExternalAuthSettings
{
    public const string Section = "ExternalAuth";

    public OAuthProviderSettings Google   { get; set; } = new();
    public OAuthProviderSettings Facebook { get; set; } = new();
    public OAuthProviderSettings Twitter  { get; set; } = new();

    /// <summary>
    /// URL the frontend Angular app is hosted at.
    /// Used to redirect back from OAuth callbacks.
    /// </summary>
    public string FrontendBaseUrl { get; set; } = "http://localhost:4200";
}

public sealed class OAuthProviderSettings
{
    public string ClientId     { get; set; } = string.Empty;
    public string ClientSecret { get; set; } = string.Empty;
}


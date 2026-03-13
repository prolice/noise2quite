namespace Noise2Quite.Api.Data.Entities;

/// <summary>Key-value pair for user-specific settings/preferences, stored as JSON value.</summary>
public sealed class UserPreference
{
    public int    Id     { get; set; }
    public string UserId { get; set; } = string.Empty;
    public AppUser User  { get; set; } = null!;

    /// <summary>Preference key, e.g. "map.defaultZoom", "ui.theme", "notifications.enabled".</summary>
    public string Key { get; set; } = string.Empty;

    /// <summary>JSON-encoded value for the preference.</summary>
    public string JsonValue { get; set; } = "null";

    public DateTimeOffset UpdatedAt { get; set; } = DateTimeOffset.UtcNow;
}


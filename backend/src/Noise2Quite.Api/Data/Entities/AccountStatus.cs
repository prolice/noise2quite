namespace Noise2Quite.Api.Data.Entities;

/// <summary>Lifecycle status of a user account.</summary>
public enum AccountStatus
{
    /// <summary>Pending email verification or admin approval.</summary>
    Pending = 0,

    /// <summary>Fully active account.</summary>
    Active = 1,

    /// <summary>Manually disabled by an admin.</summary>
    Disabled = 2,

    /// <summary>Locked out after too many failed login attempts.</summary>
    Locked = 3
}


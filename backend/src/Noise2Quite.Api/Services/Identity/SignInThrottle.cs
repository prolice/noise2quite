using System.Net;

namespace Noise2Quite.Api.Services.Identity;

/// <summary>
/// Slows down whoever guesses passwords, without shutting the owner out: the failures are counted for
/// each account and address, not for the account alone. In memory, so a restart forgets them.
/// </summary>
public sealed class SignInThrottle(TimeProvider clock)
{
    /// <summary>Tries on one account from one address.</summary>
    public const int PerAddress = 5;
    /// <summary>Tries on one account from all the addresses it never signed in from: guessing from many places.</summary>
    public const int FromStrangers = 50;
    public static readonly TimeSpan Window = TimeSpan.FromMinutes(15);

    private static readonly TimeSpan Remembered = TimeSpan.FromDays(30);
    private const string Strangers = "*";

    private readonly Lock _lock = new();
    private readonly Dictionary<(string User, string Address), (int Count, DateTimeOffset Until)> _tries = [];
    private readonly Dictionary<(string User, string Address), DateTimeOffset> _known = [];
    private DateTimeOffset _nextCleaning;

    /// <summary>
    /// Counts a try before the password is read, so that simultaneous ones count too. False: do not read it.
    /// </summary>
    public bool TryStart(string userId, IPAddress? address)
    {
        var mine = (userId, RateLimits.ClientKey(address));
        lock (_lock)
        {
            var now = clock.GetUtcNow();
            Clean(now);
            var stranger = !_known.ContainsKey(mine);
            if (CountOf(mine) >= PerAddress || stranger && CountOf((userId, Strangers)) >= FromStrangers) return false;
            Add(mine, now);
            if (stranger) Add((userId, Strangers), now);
            return true;
        }
    }

    /// <summary>The owner is there: their failures are forgotten, and this address is one of theirs.</summary>
    public void Succeeded(string userId, IPAddress? address)
    {
        var mine = (userId, RateLimits.ClientKey(address));
        lock (_lock)
        {
            _tries.Remove(mine);
            _known[mine] = clock.GetUtcNow() + Remembered;
        }
    }

    /// <summary>The account is deleted: the addresses it was used from go too.</summary>
    public void Forget(string userId)
    {
        lock (_lock)
        {
            foreach (var key in _tries.Keys.Where(k => k.User == userId).ToList()) _tries.Remove(key);
            foreach (var key in _known.Keys.Where(k => k.User == userId).ToList()) _known.Remove(key);
        }
    }

    private int CountOf((string, string) key) => _tries.TryGetValue(key, out var t) ? t.Count : 0;

    private void Add((string, string) key, DateTimeOffset now)
        => _tries[key] = _tries.TryGetValue(key, out var t) ? (t.Count + 1, t.Until) : (1, now + Window);

    private void Clean(DateTimeOffset now)
    {
        foreach (var (key, t) in _tries) if (t.Until <= now) _tries.Remove(key);
        if (now < _nextCleaning) return;
        _nextCleaning = now + TimeSpan.FromHours(1);
        foreach (var (key, until) in _known) if (until <= now) _known.Remove(key);
    }
}

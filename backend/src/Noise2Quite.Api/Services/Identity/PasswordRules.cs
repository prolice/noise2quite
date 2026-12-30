using Microsoft.AspNetCore.Identity;
using Noise2Quite.Api.Data.Entities;

namespace Noise2Quite.Api.Services.Identity;

/// <summary>
/// A password is long and not one of those tried first. No capital or digit is asked for:
/// that gives "Password1". Checked when a password is chosen, never at sign-in.
/// </summary>
public sealed class PasswordRules : IPasswordValidator<AppUser>
{
    public const int MinLength = 12;
    public const string TooEasy = "This password is too easy to guess. Choose another one, for example a few unrelated words.";

    /// <summary>What must remain once the words that anybody would try are taken away.</summary>
    private const int MinOwnLetters = 8, MinDifferentLetters = 5;

    private static readonly string[] Expected =
        ["noise2quite", "password", "passw0rd", "motdepasse", "wachtwoord", "passwort", "administrator", "admin", "welcome", "qwerty", "azerty", "qwertz"];

    /// <summary>Those of 12 characters or more among the 100,000 most used (SecLists, xato-net, MIT licence).</summary>
    private static readonly Lazy<HashSet<string>> Common = new(() =>
    {
        using var reader = new StreamReader(typeof(PasswordRules).Assembly.GetManifestResourceStream("common-passwords.txt")!);
        return reader.ReadToEnd().Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToHashSet();
    });

    public Task<IdentityResult> ValidateAsync(UserManager<AppUser> manager, AppUser user, string? password)
        => Task.FromResult(IsTooEasy(password ?? "", user.UserName, user.Email)
            ? IdentityResult.Failed(new IdentityError { Code = nameof(TooEasy), Description = TooEasy })
            : IdentityResult.Success);

    public static bool IsTooEasy(string password, string? username, string? email)
    {
        var own = password.ToLowerInvariant();
        if (own.Distinct().Count() < MinDifferentLetters || Common.Value.Contains(own)) return true;

        foreach (var word in new[] { email, username, email?.Split('@')[0] }.Concat(Expected))
        {
            if (word is not { Length: >= 3 }) continue;
            var rest = own.Replace(word.ToLowerInvariant(), "");
            if (rest.Length < MinOwnLetters && rest.Length < own.Length) return true;
        }
        return false;
    }
}

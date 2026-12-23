using System.Net;
using System.Net.Mail;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models.Auth;

namespace Noise2Quite.Api.Services.Identity;

/// <summary>Any SMTP service. Without a host nothing is sent, and resetting a password by email is refused.</summary>
public sealed class EmailSettings
{
    public const string Section = "Email";

    public string Host     { get; init; } = string.Empty;
    public int    Port     { get; init; } = 587;
    public bool   UseTls   { get; init; } = true;
    public string Username { get; init; } = string.Empty;
    public string Password { get; init; } = string.Empty;
    public string From     { get; init; } = string.Empty;
}

/// <summary>Sends the link that lets someone choose a new password. The token appears nowhere else.</summary>
public sealed class PasswordResetMailer(
    IOptions<EmailSettings> email, IOptions<ExternalAuthSettings> frontend, ILogger<PasswordResetMailer> log) : IDisposable
{
    public static readonly TimeSpan LinkLifetime = TimeSpan.FromHours(1);

    /// <summary>A stranger must not be able to fill the mailbox of someone else.</summary>
    private static readonly TimeSpan BetweenRequests = TimeSpan.FromMinutes(5);

    private readonly MemoryCache _recent = new(new MemoryCacheOptions());

    public bool Enabled => email.Value is { Host.Length: > 0, From.Length: > 0 };

    /// <summary>
    /// For a request made without signing in. Does not wait for the mail server:
    /// the delay would tell that the account exists.
    /// </summary>
    public async Task RequestAsync(UserManager<AppUser> users, AppUser user)
    {
        if (_recent.TryGetValue(user.Id, out _)) return;
        _recent.Set(user.Id, true, BetweenRequests);

        var token = await users.GeneratePasswordResetTokenAsync(user);
        _ = Task.Run(() => SendAsync(user, token));
    }

    /// <summary>False when the mail server did not take the message.</summary>
    public async Task<bool> SendAsync(AppUser user, string token)
    {
        try
        {
            var settings = email.Value;
            // After the "#", so that the token is never sent to the web server.
            var link = $"{frontend.Value.FrontendBaseUrl}/#/reset-password"
                       + $"?email={Uri.EscapeDataString(user.Email!)}&token={Uri.EscapeDataString(token)}";

            using var message = new MailMessage(settings.From, user.Email!, "Choose a new Noise2Quite password",
                $"""
                Someone asked for a new password for your Noise2Quite account.

                Choose it here within one hour:
                {link}

                If it was not you, ignore this message: your password has not changed.
                """);
            using var smtp = new SmtpClient(settings.Host, settings.Port) { EnableSsl = settings.UseTls };
            if (settings.Username.Length > 0) smtp.Credentials = new NetworkCredential(settings.Username, settings.Password);

            using var tooLong = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            await smtp.SendMailAsync(message, tooLong.Token);
            log.LogInformation("[Auth] Password reset link sent to {UserId}", user.Id);
            return true;
        }
        catch (Exception ex)
        {
            log.LogError(ex, "[Auth] Password reset link not sent to {UserId}", user.Id);
            return false;
        }
    }

    public void Dispose() => _recent.Dispose();
}

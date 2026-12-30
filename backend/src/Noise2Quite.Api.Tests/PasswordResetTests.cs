using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Models.Auth;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

public sealed class PasswordResetTests
{
    private const string Mail = "someone@example.org";

    /// <summary>A mail server that keeps what it receives.</summary>
    private sealed class MailServer : IDisposable
    {
        private readonly TcpListener _listener = new(IPAddress.Loopback, 0);
        private readonly System.Threading.Channels.Channel<string> _received = System.Threading.Channels.Channel.CreateUnbounded<string>();

        public MailServer() { _listener.Start(); _ = RunAsync(); }
        public int  Port  => ((IPEndPoint)_listener.LocalEndpoint).Port;
        public bool Empty => _received.Reader.Count == 0;
        public void Dispose() => _listener.Stop();

        /// <summary>The next message, its text decoded.</summary>
        public async Task<string> NextAsync()
        {
            var message = await _received.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(10));
            var split   = message.IndexOf("\r\n\r\n", StringComparison.Ordinal);
            var body    = message[split..];
            if (message.Contains("quoted-printable")) body = Uri.UnescapeDataString(body.Replace("=\r\n", "").Replace("%", "%25").Replace('=', '%'));
            if (message.Contains("base64")) body = Encoding.UTF8.GetString(Convert.FromBase64String(body.Trim()));
            return message[..split] + body;
        }

        private async Task RunAsync()
        {
            while (true)
            {
                using var client = await _listener.AcceptTcpClientAsync();
                using var reader = new StreamReader(client.GetStream());
                await using var writer = new StreamWriter(client.GetStream()) { AutoFlush = true, NewLine = "\r\n" };
                await writer.WriteLineAsync("220 test");
                while (await reader.ReadLineAsync() is { } line)
                {
                    if (line == "DATA")
                    {
                        await writer.WriteLineAsync("354 go");
                        var text = new StringBuilder();
                        while (await reader.ReadLineAsync() is { } l && l != ".") text.Append(l.StartsWith('.') ? l[1..] : l).Append("\r\n");
                        await _received.Writer.WriteAsync(text.ToString());
                    }
                    await writer.WriteLineAsync(line == "QUIT" ? "221 bye" : "250 ok");
                    if (line == "QUIT") break;
                }
            }
        }
    }

    private static ApiFactory Api(MailServer server) => new("Development",
        ("Email:Host", "127.0.0.1"), ("Email:Port", server.Port.ToString()), ("Email:UseTls", "false"), ("Email:From", "noreply@example.org"));

    private static async Task<TokenResponse> RegisterAsync(HttpClient client)
    {
        var answer = await client.PostAsJsonAsync("/api/auth/register", new { Email = Mail, Username = "local", Password = "a-first-secret" });
        return (await answer.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<TokenResponse>())!;
    }

    private static string TokenIn(string message)
    {
        var start = message.IndexOf($"http://localhost:4200/#/reset-password?email={Uri.EscapeDataString(Mail)}&token=", StringComparison.Ordinal);
        Assert.True(start >= 0, message);
        return Uri.UnescapeDataString(message[start..].Split('\r', '\n')[0].Split("token=")[1]);
    }

    private static Task<HttpResponseMessage> ResetAsync(HttpClient client, string token, string mail = Mail)
        => client.PostAsJsonAsync("/api/auth/reset-password", new { Email = mail, Token = token, NewPassword = "another-secret" });

    [Fact]
    public async Task ForgottenPassword_IsReplacedThroughTheLinkInTheMail()
    {
        using var server = new MailServer();
        using var api    = Api(server);
        var client  = api.CreateClient();
        var session = await RegisterAsync(client);
        using var scope = api.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        db.UserLogins.Add(new() { LoginProvider = "Facebook", ProviderKey = "stranger", UserId = await IdAsync(api) });
        await db.SaveChangesAsync();

        var known   = await client.PostAsJsonAsync("/api/auth/forgot-password", new { Email = Mail });
        var unknown = await client.PostAsJsonAsync("/api/auth/forgot-password", new { Email = "nobody@example.org" });
        Assert.Equal(HttpStatusCode.OK, known.StatusCode);
        Assert.Equal(await known.Content.ReadAsStringAsync(), await unknown.Content.ReadAsStringAsync());

        var message = await server.NextAsync();
        Assert.Contains($"To: {Mail}", message);
        var token = TokenIn(message);
        Assert.Equal(HttpStatusCode.OK, (await ResetAsync(client, token)).StatusCode);
        await api.SignInAsync("local", "another-secret");

        // The link works once, the sessions and logins from before are gone, and the address is confirmed.
        Assert.Equal(HttpStatusCode.BadRequest, (await ResetAsync(client, token)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized,
            (await client.PostAsJsonAsync("/api/auth/refresh", new { session.RefreshToken })).StatusCode);
        Assert.True(await db.Users.Where(u => u.Email == Mail).Select(u => u.EmailConfirmed).SingleAsync());
        Assert.False(await db.UserLogins.AnyAsync(), "whoever linked a login before the address was proved is out");
        Assert.True(server.Empty);
    }

    [Fact]
    public async Task SecondRequestInFiveMinutes_SendsNothing()
    {
        using var server = new MailServer();
        using var api    = Api(server);
        var client = api.CreateClient();
        await RegisterAsync(client);
        for (var i = 0; i < 2; i++) await client.PostAsJsonAsync("/api/auth/forgot-password", new { Email = Mail });
        await server.NextAsync();
        await Task.Delay(300);
        Assert.True(server.Empty);
    }

    [Fact]
    public async Task WrongToken_GetsTheSameAnswerAsAnUnknownAddress()
    {
        using var api = new ApiFactory();
        var client = api.CreateClient();
        await RegisterAsync(client);
        async Task<string> AnswerAsync(string mail)
        {
            var answer = await ResetAsync(client, "wrong", mail);
            return $"{answer.StatusCode} {System.Text.RegularExpressions.Regex.Replace(await answer.Content.ReadAsStringAsync(), "\"traceId\":\"[^\"]*\"", "")}";
        }
        var known = await AnswerAsync(Mail);
        Assert.StartsWith("BadRequest", known);
        Assert.Equal(known, await AnswerAsync("nobody@example.org"));
    }

    [Fact]
    public async Task Administrator_SendsTheLinkWithoutSeeingIt()
    {
        using var server = new MailServer();
        using var api    = Api(server);
        await RegisterAsync(api.CreateClient());
        var admin = await api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);

        var answer = await admin.PostAsync($"/api/admin/users/{await IdAsync(api)}/reset-password", null);
        Assert.Equal(HttpStatusCode.NoContent, answer.StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await ResetAsync(admin, TokenIn(await server.NextAsync()))).StatusCode);

        server.Dispose();
        answer = await admin.PostAsync($"/api/admin/users/{await IdAsync(api)}/reset-password", null);
        Assert.Equal(HttpStatusCode.BadGateway, answer.StatusCode);
    }

    [Fact]
    public async Task WithoutMailServer_BothRoutesSaySo()
    {
        using var api = new ApiFactory();
        await RegisterAsync(api.CreateClient());
        var admin = await api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        foreach (var mail in new[] { Mail, "nobody@example.org" })
            Assert.Equal(HttpStatusCode.ServiceUnavailable, (await admin.PostAsJsonAsync("/api/auth/forgot-password", new { Email = mail })).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await admin.PostAsync($"/api/admin/users/{await IdAsync(api)}/reset-password", null)).StatusCode);
    }

    private static async Task<string> IdAsync(ApiFactory api)
    {
        using var scope = api.Services.CreateScope();
        return await scope.ServiceProvider.GetRequiredService<AppDbContext>().Users.Where(u => u.Email == Mail).Select(u => u.Id).SingleAsync();
    }
}

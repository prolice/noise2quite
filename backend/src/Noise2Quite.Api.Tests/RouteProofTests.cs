using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

/// <summary>An account opens the check of the routes flown by handing in the official charts, bit for bit those in force.</summary>
public sealed class RouteProofTests : IAsyncLifetime
{
    private const int Member = 2, Premium = 3, PowerUser = 4;
    private const string Password = "only-for-the-tests", Mine = "/api/user/route-proof", Asked = "/api/admin/route-documents";

    private readonly ApiFactory _api = new("Development", ("RateLimiting:Login", "1000"),
        ("TrackHistory:Folder", Path.Combine(Path.GetTempPath(), "n2q-no-day")));   // a history without any day
    private HttpClient _admin = null!, _member = null!, _premium = null!, _other = null!, _power = null!;

    private static readonly byte[] Sid1 = Pdf("departures 06"), Sid2 = Pdf("departures 24"), Iac1 = Pdf("approach 24"), Sid1Next = Pdf("departures 06, next version");

    private static byte[] Pdf(string content) => Encoding.ASCII.GetBytes($"%PDF-1.6\n{content}\n%%EOF");

    public async Task InitializeAsync()
    {
        await CreateAsync("member", Member);
        await CreateAsync("premium", Premium);
        await CreateAsync("other", Premium);
        await CreateAsync("power", PowerUser);
        _admin   = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        _member  = await _api.SignInAsync("member", Password);
        _premium = await _api.SignInAsync("premium", Password);
        _other   = await _api.SignInAsync("other", Password);
        _power   = await _api.SignInAsync("power", Password);
    }

    public Task DisposeAsync() { _api.Dispose(); return Task.CompletedTask; }

    private async Task CreateAsync(string name, int level)
    {
        using var scope = _api.Services.CreateScope();
        var user = new AppUser { UserName = name, Email = $"{name}@example.com", AccessLevelId = level };
        Assert.True((await scope.ServiceProvider.GetRequiredService<UserManager<AppUser>>().CreateAsync(user, Password)).Succeeded);
    }

    private static object Document(string id, byte[] file) => new
    {
        id, title = $"Chart {id}", url = $"https://publisher.example/{id}.pdf", sha256 = RouteProofService.Fingerprint(file),
    };

    private Task<HttpResponseMessage> AskAsync(byte[] firstChart)
        => _admin.PutAsJsonAsync(Asked, new { sourcePage = "https://publisher.example/EBCI", documents = new[] { Document("SID01", firstChart), Document("SID02", Sid2), Document("IAC01", Iac1) } });

    private static Task<HttpResponseMessage> SendAsync(HttpClient client, byte[] file, string name = "chart.pdf")
        => client.PostAsync($"{Mine}?name={name}", new ByteArrayContent(file) { Headers = { ContentType = new("application/pdf") } });

    private static async Task<JsonElement> StateAsync(HttpClient client)
    {
        var answer = await client.GetAsync(Mine);
        Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
        Assert.True(answer.Headers.CacheControl!.NoStore);
        return await answer.Content.ReadFromJsonAsync<JsonElement>();
    }

    private static async Task<bool> GrantedAsync(HttpClient client) => (await StateAsync(client)).GetProperty("granted").GetBoolean();

    [Fact]
    public async Task TheThreeChartsInForce_OpenTheAccess()
    {
        var before = await StateAsync(_premium);
        Assert.True(before.GetProperty("permitted").GetBoolean());
        Assert.False(before.GetProperty("open").GetBoolean());   // nothing asked for yet
        Assert.False(before.GetProperty("granted").GetBoolean());
        Assert.Equal(HttpStatusCode.BadRequest, (await SendAsync(_premium, Sid1)).StatusCode);

        Assert.Equal(HttpStatusCode.OK, (await AskAsync(Sid1)).StatusCode);
        var asked = await StateAsync(_premium);
        Assert.Equal(3, asked.GetProperty("documents").GetArrayLength());
        Assert.Equal("https://publisher.example/SID01.pdf", asked.GetProperty("documents")[0].GetProperty("url").GetString());
        Assert.DoesNotContain("sha256", asked.GetRawText(), StringComparison.OrdinalIgnoreCase);   // the fingerprints are not handed out

        // Any order: a chart is recognised by its content.
        var first = await SendAsync(_premium, Iac1);
        Assert.Equal("IAC01", (await first.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("document").GetString());
        await SendAsync(_premium, Sid2);
        Assert.False(await GrantedAsync(_premium));
        await SendAsync(_premium, Sid1);
        Assert.True(await GrantedAsync(_premium));

        Assert.False(await GrantedAsync(_other));   // the receipts of one account open nothing for another
        Assert.Equal(1, (await (await _admin.GetAsync(Asked)).Content.ReadFromJsonAsync<JsonElement>()).GetProperty("accounts").GetInt32());
    }

    [Fact]
    public async Task AnyOtherFile_IsRefused()
    {
        await AskAsync(Sid1);
        foreach (var file in new[] { Pdf("another chart"), Sid1.Append((byte)'\n').ToArray(), Encoding.ASCII.GetBytes("<html>not found</html>"), [] })
        {
            var answer = await SendAsync(_premium, file);
            Assert.Equal(HttpStatusCode.BadRequest, answer.StatusCode);
        }
        Assert.All((await StateAsync(_premium)).GetProperty("documents").EnumerateArray(), d => Assert.Equal(JsonValueKind.Null, d.GetProperty("receivedUtc").ValueKind));
    }

    [Fact]
    public async Task ANewVersionOfAChart_ClosesTheAccessUntilItIsSent()
    {
        await AskAsync(Sid1);
        foreach (var file in new[] { Sid1, Sid2, Iac1 }) await SendAsync(_premium, file);
        Assert.True(await GrantedAsync(_premium));

        await AskAsync(Sid1Next);
        var state = await StateAsync(_premium);
        Assert.False(state.GetProperty("granted").GetBoolean());
        Assert.Equal(JsonValueKind.Null, state.GetProperty("documents")[0].GetProperty("receivedUtc").ValueKind);
        Assert.NotEqual(JsonValueKind.Null, state.GetProperty("documents")[1].GetProperty("receivedUtc").ValueKind);   // the unchanged charts stay

        Assert.Equal(HttpStatusCode.BadRequest, (await SendAsync(_premium, Sid1)).StatusCode);   // the former version
        await SendAsync(_premium, Sid1Next);
        Assert.True(await GrantedAsync(_premium));
    }

    [Fact]
    public async Task OnlyPremiumAndAbove_AndThoseWhoReceiveTheRoutesHandInNothing()
    {
        await AskAsync(Sid1);
        var member = await StateAsync(_member);
        Assert.False(member.GetProperty("permitted").GetBoolean());
        Assert.Equal(0, member.GetProperty("documents").GetArrayLength());
        Assert.Equal(HttpStatusCode.BadRequest, (await SendAsync(_member, Sid1)).StatusCode);
        Assert.False(await GrantedAsync(_member));

        var power = await StateAsync(_power);
        Assert.True(power.GetProperty("exempt").GetBoolean());
        Assert.True(power.GetProperty("granted").GetBoolean());

        Assert.Equal(HttpStatusCode.Unauthorized, (await _api.CreateClient().GetAsync(Mine)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await _premium.GetAsync(Asked)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await _premium.PutAsJsonAsync(Asked, new { documents = Array.Empty<object>() })).StatusCode);
    }

    [Fact]
    public async Task TheAccount_CanEraseItsReceipts_AndTheAdministratorCanAskForNothing()
    {
        await AskAsync(Sid1);
        foreach (var file in new[] { Sid1, Sid2, Iac1 }) await SendAsync(_premium, file);
        Assert.Equal(HttpStatusCode.NoContent, (await _premium.DeleteAsync(Mine)).StatusCode);
        Assert.False(await GrantedAsync(_premium));

        foreach (var file in new[] { Sid1, Sid2, Iac1 }) await SendAsync(_premium, file);
        Assert.Equal(HttpStatusCode.NoContent, (await _admin.DeleteAsync(Asked)).StatusCode);
        Assert.False(await GrantedAsync(_premium));
        Assert.True(await GrantedAsync(_power));
        Assert.Equal(HttpStatusCode.NotFound, (await _admin.DeleteAsync(Asked)).StatusCode);
    }

    [Fact]
    public async Task TheCheckOfTheRoutesFlown_OpensWithTheProofOnly()
    {
        var from  = DateTimeOffset.UtcNow.AddDays(-3).ToUnixTimeSeconds();   // recent enough for every account
        var check = $"/api/history/route-check?from={from}&to={from + 86400}";
        await AskAsync(Sid1);
        Assert.Equal(HttpStatusCode.Unauthorized, (await _api.CreateClient().GetAsync(check)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await _member.GetAsync(check)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await _premium.GetAsync(check)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await _premium.GetAsync($"/api/history/route-check/flight?icao24=abc123&start={from}")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await _premium.GetAsync("/api/history/route-check/corridors")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await _member.GetAsync("/api/history/route-check/corridors")).StatusCode);

        foreach (var file in new[] { Sid1, Sid2, Iac1 }) await SendAsync(_premium, file);
        // Let in: no route is loaded on the test server, which is what it then says.
        Assert.Equal(HttpStatusCode.NotFound, (await _premium.GetAsync(check)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _power.GetAsync(check)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _premium.GetAsync("/api/history/route-check/corridors")).StatusCode);
    }

    [Fact]
    public async Task OnlyTheReceiptIsKept()
    {
        await AskAsync(Sid1);
        await SendAsync(_premium, Sid1, "../../EBCI_SID01_v29.pdf");
        using var scope = _api.Services.CreateScope();
        var receipt = Assert.Single(scope.ServiceProvider.GetRequiredService<Noise2Quite.Api.Data.AppDbContext>().RouteProofs);
        Assert.Equal(("EBCI", "SID01", "EBCI_SID01_v29.pdf", (long)Sid1.Length), (receipt.Icao, receipt.DocumentId, receipt.FileName, receipt.Bytes));
        Assert.Equal(RouteProofService.Fingerprint(Sid1), receipt.Sha256);
    }

    [Theory]
    [InlineData("SID 01", "Chart", "https://p.example/a.pdf", "The short name has a space")]
    [InlineData("SID01", "", "https://p.example/a.pdf", "No title")]
    [InlineData("SID01", "Chart", "http://p.example/a.pdf", "Not https")]
    [InlineData("SID01", "Chart", "javascript:alert(1)", "Not an address of the web")]
    public void AChartBadlyDescribed_IsRefused(string id, string title, string url, string why)
    {
        var hash = RouteProofService.Fingerprint(Sid1);
        Assert.True(RouteProofService.Clean(null, [new RouteDocument(id, title, url, hash)], DateTimeOffset.UnixEpoch, out var error) is null, why);
        Assert.NotEmpty(error);
    }

    [Fact]
    public void TheList_NeedsFingerprintsThatDiffer()
    {
        var hash = RouteProofService.Fingerprint(Sid1);
        Assert.Null(RouteProofService.Clean(null, [], DateTimeOffset.UnixEpoch, out _));
        Assert.Null(RouteProofService.Clean(null, [new("A", "A", "https://p.example/a.pdf", "abc")], DateTimeOffset.UnixEpoch, out _));
        Assert.Null(RouteProofService.Clean(null, [new("A", "A", "https://p.example/a.pdf", hash), new("B", "B", "https://p.example/b.pdf", hash)], DateTimeOffset.UnixEpoch, out _));
        Assert.Null(RouteProofService.Clean("ftp://p.example", [new("A", "A", "https://p.example/a.pdf", hash)], DateTimeOffset.UnixEpoch, out _));
        var kept = RouteProofService.Clean(null, [new(" A ", " A ", "https://p.example/a.pdf", hash.ToUpperInvariant())], DateTimeOffset.UnixEpoch, out _);
        Assert.Equal(new RouteDocument("A", "A", "https://p.example/a.pdf", hash), Assert.Single(kept!.Documents));
    }
}

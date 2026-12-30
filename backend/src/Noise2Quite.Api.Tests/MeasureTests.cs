using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

/// <summary>Collectors push the levels of the real meters with a key; administrators follow what was received.</summary>
public sealed class MeasureTests : IAsyncLifetime
{
    private const string Password = "only-for-the-tests", Push = "/api/measures/EBCI", Admin = "/api/admin/measures";
    private static readonly TimeZoneInfo Brussels = TimeZoneInfo.FindSystemTimeZoneById("Europe/Brussels");

    private readonly ApiFactory _api = new("Development", ("RateLimiting:Login", "1000"));
    private HttpClient _admin = null!, _premium = null!, _visitor = null!;
    /// <summary>Start of the hour before the present one: recent enough to be accepted, and over.</summary>
    private readonly long _hour = DateTimeOffset.UtcNow.ToUnixTimeSeconds() / 3600 * 3600 - 3600;

    public async Task InitializeAsync()
    {
        using (var scope = _api.Services.CreateScope())
        {
            var user = new AppUser { UserName = "premium", Email = "premium@example.com", AccessLevelId = 3 };
            Assert.True((await scope.ServiceProvider.GetRequiredService<UserManager<AppUser>>().CreateAsync(user, Password)).Succeeded);
        }
        _admin   = await _api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        _premium = await _api.SignInAsync("premium", Password);
        _visitor = _api.CreateClient();
    }

    public Task DisposeAsync() { _api.Dispose(); return Task.CompletedTask; }

    private string Day => TimeZoneInfo.ConvertTime(DateTimeOffset.FromUnixTimeSeconds(_hour), Brussels).ToString("yyyy-MM-dd");

    private async Task<string> KeyAsync()
        => (await (await _admin.PostAsync($"{Admin}/key", null)).Content.ReadFromJsonAsync<JsonElement>()).GetProperty("key").GetString()!;

    private Task<HttpResponseMessage> SendAsync(string? key, string lines, string collector = "A")
    {
        var request = new HttpRequestMessage(HttpMethod.Post, $"{Push}?collector={collector}") { Content = new StringContent(lines, Encoding.UTF8, "text/plain") };
        if (key is not null) request.Headers.Add("X-Collector-Key", key);
        return _visitor.SendAsync(request);
    }

    /// <summary>One level a second for one meter, from a second of the hour.</summary>
    private string Lines(int station, int from, int count, double level)
        => string.Join('\n', Enumerable.Range(from, count).Select(s => FormattableString.Invariant($"{station},{_hour + s},{level:0.0},0")));

    [Fact]
    public async Task OnlyAKeyHolder_Pushes()
    {
        Assert.Equal(HttpStatusCode.Unauthorized, (await SendAsync(null, Lines(101, 0, 5, 50))).StatusCode);   // no key exists yet
        Assert.Equal(HttpStatusCode.Unauthorized, (await SendAsync("n2q_guess", Lines(101, 0, 5, 50))).StatusCode);

        var key = await KeyAsync();
        Assert.Equal(HttpStatusCode.Unauthorized, (await SendAsync(key + "x", Lines(101, 0, 5, 50))).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await SendAsync(key, Lines(101, 0, 5, 50))).StatusCode);

        // The key of another airport's path, a bad collector name.
        var elsewhere = new HttpRequestMessage(HttpMethod.Post, "/api/measures/KORD") { Content = new StringContent(Lines(101, 0, 5, 50)) };
        elsewhere.Headers.Add("X-Collector-Key", key);
        Assert.Equal(HttpStatusCode.Unauthorized, (await _visitor.SendAsync(elsewhere)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await SendAsync(key, Lines(101, 0, 5, 50), "no way")).StatusCode);

        // A new key replaces the former one; removing it stops every collector.
        var second = await KeyAsync();
        Assert.Equal(HttpStatusCode.Unauthorized, (await SendAsync(key, Lines(101, 5, 5, 50))).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await SendAsync(second, Lines(101, 5, 5, 50))).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await _admin.DeleteAsync($"{Admin}/key")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await SendAsync(second, Lines(101, 10, 5, 50))).StatusCode);
    }

    [Fact]
    public async Task ASecond_IsKeptOnce_WhoeverSendsIt()
    {
        var key = await KeyAsync();
        var first = await (await SendAsync(key, Lines(101, 0, 100, 50), "A")).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(100, first.GetProperty("accepted").GetInt32());

        // The other collector overlaps by forty seconds and brings a louder level: what was known stays.
        var second = await (await SendAsync(key, Lines(101, 60, 100, 80) + "\nnot a line\n101,12,50,0\n101," + (_hour + 5) + ",999,0", "B")).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(60, second.GetProperty("accepted").GetInt32());
        Assert.Equal(40, second.GetProperty("duplicates").GetInt32());
        Assert.Equal(3, second.GetProperty("rejected").GetInt32());   // no fields, a time long past, an impossible level

        var hour = await _admin.GetFromJsonAsync<JsonElement>($"{Admin}/stations/101/hours/{_hour / 3600}");
        var levels = hour.GetProperty("levels");
        Assert.Equal(50, levels[99].GetDouble());
        Assert.Equal(80, levels[100].GetDouble());
        Assert.Equal(JsonValueKind.Null, levels[160].ValueKind);

        var overview = await _admin.GetFromJsonAsync<JsonElement>(Admin);
        Assert.Equal(160, overview.GetProperty("store").GetProperty("count").GetInt64());
        Assert.Equal(["A", "B"], overview.GetProperty("collectors").EnumerateArray().Select(c => c.GetProperty("name").GetString()).ToArray());
        Assert.Equal(_hour + 159, overview.GetProperty("store").GetProperty("lastAt").GetInt64());
    }

    [Fact]
    public async Task ADay_GivesLevelsHolesAndWeather()
    {
        var key = await KeyAsync();
        // Meter 101: ten quiet minutes, a hole of one minute, then twenty loud seconds. Meter 106 has a weather mast.
        var lines = Lines(101, 0, 600, 40) + "\n" + Lines(101, 660, 20, 70) + "\n" + $"106,{_hour},45.5,0,3.5,220,9,1012,0,80";
        Assert.Equal(HttpStatusCode.OK, (await SendAsync(key, lines)).StatusCode);

        var day = await _admin.GetFromJsonAsync<JsonElement>($"{Admin}/days/{Day}");
        Assert.Equal(_hour, day.GetProperty("from").GetInt64());   // nothing is missing before the first measure
        var meter = day.GetProperty("stations").EnumerateArray().Single(s => s.GetProperty("station").GetInt32() == 101);
        Assert.Equal(620, meter.GetProperty("count").GetInt32());
        Assert.Equal(70, meter.GetProperty("max").GetDouble());
        Assert.Equal(_hour + 660, meter.GetProperty("maxAt").GetInt64());
        Assert.Equal(40, meter.GetProperty("l90").GetDouble());
        Assert.Equal(1, meter.GetProperty("events").GetInt32());
        // Energy mean of 600 s at 40 dB and 20 s at 70 dB.
        Assert.Equal(Math.Round(10 * Math.Log10((600 * 1e4 + 20 * 1e7) / 620), 1), meter.GetProperty("leq").GetDouble());
        var gap = meter.GetProperty("gaps").EnumerateArray().First();
        Assert.Equal(_hour + 600, gap.GetProperty("from").GetInt64());
        Assert.Equal(60, gap.GetProperty("seconds").GetInt32());

        var weather = day.GetProperty("weather");
        Assert.Equal(106, weather.GetProperty("station").GetInt32());
        Assert.Contains(weather.GetProperty("wind").EnumerateArray(), v => v.ValueKind == JsonValueKind.Number && v.GetDouble() == 3.5);

        var csv = await _admin.GetStringAsync($"{Admin}/stations/101/days/{Day}/csv");
        Assert.Equal(621, csv.Split('\n', StringSplitOptions.RemoveEmptyEntries).Length);   // a heading and 620 seconds
        Assert.Contains($"{_hour + 660},70.0", csv);

        Assert.Equal(HttpStatusCode.NoContent, (await _admin.DeleteAsync($"{Admin}/days/{Day}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _admin.GetAsync($"{Admin}/days/{Day}")).StatusCode);
    }

    private async Task<JsonElement> CampaignAsync(string key)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, $"{Push}/campaign");
        request.Headers.Add("X-Collector-Key", key);
        return await (await _visitor.SendAsync(request)).Content.ReadFromJsonAsync<JsonElement>();
    }

    private Task<HttpResponseMessage> StopAtAsync(HttpClient who, DateTimeOffset when)
        => who.PutAsJsonAsync($"{Admin}/campaign", new { untilLocal = TimeZoneInfo.ConvertTime(when, Brussels).ToString("yyyy-MM-dd'T'HH:mm") });

    [Fact]
    public async Task ACampaign_StopsAtItsTime_AndAnotherStartsFromTheConsole()
    {
        var key = await KeyAsync();
        long Now() => DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        string Line(long t) => $"101,{t},50.0,0";

        // Nobody gave a stop time yet: everything is recorded.
        var open = await CampaignAsync(key);
        Assert.True(open.GetProperty("running").GetBoolean());
        Assert.Equal(JsonValueKind.Null, open.GetProperty("until").ValueKind);
        Assert.Equal(HttpStatusCode.Unauthorized, (await _visitor.GetAsync($"{Push}/campaign")).StatusCode);

        Assert.Equal(HttpStatusCode.BadRequest, (await StopAtAsync(_admin, DateTimeOffset.UtcNow.AddHours(-2))).StatusCode);   // already past
        Assert.Equal(HttpStatusCode.BadRequest, (await _admin.PutAsJsonAsync($"{Admin}/campaign", new { untilLocal = "tomorrow" })).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await StopAtAsync(_premium, DateTimeOffset.UtcNow.AddHours(2))).StatusCode);

        // A stop time, then another one while the campaign runs: the same campaign, which keeps what came before it.
        Assert.Equal(HttpStatusCode.OK, (await StopAtAsync(_admin, DateTimeOffset.UtcNow.AddHours(2))).StatusCode);
        var first = (await CampaignAsync(key)).GetProperty("until").GetInt64();
        Assert.InRange(first, Now() + 7000, Now() + 7300);
        Assert.Equal(HttpStatusCode.OK, (await StopAtAsync(_admin, DateTimeOffset.UtcNow.AddHours(5))).StatusCode);
        var running = await CampaignAsync(key);
        Assert.True(running.GetProperty("until").GetInt64() > first + 3 * 3600 - 120);
        Assert.Equal(0, running.GetProperty("from").GetInt64());
        Assert.Equal(1, (await _admin.GetFromJsonAsync<JsonElement>(Admin)).GetProperty("campaigns").GetArrayLength());
        Assert.Equal(1, (await (await SendAsync(key, Line(_hour))).Content.ReadFromJsonAsync<JsonElement>()).GetProperty("accepted").GetInt32());

        // Stopped: collectors are told, and a second heard afterwards is not kept.
        Assert.Equal(HttpStatusCode.NoContent, (await _admin.PostAsync($"{Admin}/campaign/stop", null)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await _admin.PostAsync($"{Admin}/campaign/stop", null)).StatusCode);
        Assert.False((await CampaignAsync(key)).GetProperty("running").GetBoolean());
        await Task.Delay(1100);
        var late = await (await SendAsync(key, Line(Now()) + "\n" + Line(_hour + 1))).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(1, late.GetProperty("outside").GetInt32());
        Assert.Equal(1, late.GetProperty("accepted").GetInt32());   // a second of the campaign that arrives late is still kept

        // A new campaign from the console: it starts now.
        Assert.Equal(HttpStatusCode.OK, (await StopAtAsync(_admin, DateTimeOffset.UtcNow.AddHours(1))).StatusCode);
        var again = await CampaignAsync(key);
        Assert.True(again.GetProperty("running").GetBoolean());
        Assert.InRange(again.GetProperty("from").GetInt64(), Now() - 5, Now());
        Assert.Equal(2, (await _admin.GetFromJsonAsync<JsonElement>(Admin)).GetProperty("campaigns").GetArrayLength());
        Assert.Equal(1, (await (await SendAsync(key, Line(Now()))).Content.ReadFromJsonAsync<JsonElement>()).GetProperty("accepted").GetInt32());

        // The time between the two campaigns is not a hole.
        var day = await _admin.GetFromJsonAsync<JsonElement>($"{Admin}/days/{TimeZoneInfo.ConvertTime(DateTimeOffset.UtcNow, Brussels):yyyy-MM-dd}");
        Assert.All(day.GetProperty("ranges").EnumerateArray(), r => Assert.True(r[1].GetInt64() > r[0].GetInt64()));
    }

    [Fact]
    public async Task OnlyAdministrators_ReadTheMeasures()
    {
        foreach (var path in new[] { Admin, $"{Admin}/days/{Day}", $"{Admin}/stations/101/hours/{_hour / 3600}", $"{Admin}/stations/101/days/{Day}/csv" })
        {
            Assert.Equal(HttpStatusCode.Unauthorized, (await _visitor.GetAsync(path)).StatusCode);
            Assert.Equal(HttpStatusCode.Forbidden, (await _premium.GetAsync(path)).StatusCode);
        }
        Assert.Equal(HttpStatusCode.Forbidden, (await _premium.PostAsync($"{Admin}/key", null)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await _premium.DeleteAsync($"{Admin}/days/{Day}")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await _admin.GetAsync(Admin)).StatusCode);   // empty, not an error
    }
}

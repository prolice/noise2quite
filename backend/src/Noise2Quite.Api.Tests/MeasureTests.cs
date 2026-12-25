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
    private const string Password = "Passw0rdPassw0rd", Push = "/api/measures/EBCI", Admin = "/api/admin/measures";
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

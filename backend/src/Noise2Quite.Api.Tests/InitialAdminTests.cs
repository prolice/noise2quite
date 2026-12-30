using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

public class InitialAdminTests
{
    private const string Chosen = "Chosen4TheFirstLogin";

    private static int Users(ApiFactory api)
    {
        using var scope = api.Services.CreateScope();
        return scope.ServiceProvider.GetRequiredService<AppDbContext>().Users.AsNoTracking().Count();
    }

    [Fact]
    public async Task Development_CreatesTheDocumentedAccount()
    {
        using var api = new ApiFactory();
        var admin = await api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        Assert.Equal(HttpStatusCode.OK, (await admin.GetAsync("/api/admin/access-levels")).StatusCode);
    }

    [Fact]
    public void Production_WithoutSettings_CreatesNobody()
    {
        using var api = new ApiFactory("Production");
        Assert.Equal(0, Users(api));
    }

    [Fact]
    public void Production_WithAShortPassword_CreatesNobody()
    {
        using var api = new ApiFactory("Production",
            ("InitialAdmin:Email", "first@example.com"), ("InitialAdmin:Password", AdminSeeder.DevelopmentPassword));
        Assert.Equal(0, Users(api));
    }

    /// <summary>And, unless the setting says otherwise, until the second step is on.</summary>
    [Theory]
    [InlineData("false", HttpStatusCode.OK)]
    [InlineData(null, HttpStatusCode.Forbidden)]
    public async Task Production_AdminHasNoPermission_UntilThePasswordIsChanged(string? secondStepRequired, HttpStatusCode then)
    {
        (string, string)[] settings = [("InitialAdmin:Email", "first@example.com"), ("InitialAdmin:Password", Chosen)];
        if (secondStepRequired is not null) settings = [.. settings, ("TwoFactor:RequiredForAdministrators", secondStepRequired)];
        using var api = new ApiFactory("Production", settings);
        const string own = "MyOwnPassword2026";

        var before = await api.SignInAsync("admin", Chosen);
        Assert.Equal(HttpStatusCode.Forbidden, (await before.GetAsync("/api/admin/access-levels")).StatusCode);

        var same = await before.PutAsJsonAsync("/api/user/password", new { CurrentPassword = Chosen, NewPassword = Chosen });
        Assert.Equal(HttpStatusCode.BadRequest, same.StatusCode);
        var changed = await before.PutAsJsonAsync("/api/user/password", new { CurrentPassword = Chosen, NewPassword = own });
        Assert.Equal(HttpStatusCode.OK, changed.StatusCode);

        var after = await api.SignInAsync("admin", own);
        Assert.Equal(then, (await after.GetAsync("/api/admin/access-levels")).StatusCode);
    }
}

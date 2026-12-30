using System.Net;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

public class SignInRulesTests
{
    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now = new(2026, 12, 30, 12, 0, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private readonly Clock _clock = new();
    private static IPAddress Address(int i) => new([203, 0, 113, (byte)i]);

    [Fact]
    public void AnAddress_TriesAgainAfterAQuarterOfAnHour()
    {
        var throttle = new SignInThrottle(_clock);
        for (var i = 0; i < SignInThrottle.PerAddress; i++) Assert.True(throttle.TryStart("ann", Address(1)));
        Assert.False(throttle.TryStart("ann", Address(1)));
        Assert.True(throttle.TryStart("bob", Address(1)));

        _clock.Now += SignInThrottle.Window;
        Assert.True(throttle.TryStart("ann", Address(1)));
    }

    [Fact]
    public void GuessingFromManyPlaces_IsStopped_ButNotTheAddressOfTheOwner()
    {
        var throttle = new SignInThrottle(_clock);
        throttle.Succeeded("ann", Address(200));
        for (var i = 0; i < SignInThrottle.FromStrangers; i++) Assert.True(throttle.TryStart("ann", Address(i)));
        Assert.False(throttle.TryStart("ann", Address(199)));
        Assert.True(throttle.TryStart("ann", Address(200)));
        Assert.True(throttle.TryStart("bob", Address(199)));
    }

    [Fact]
    public void ASuccess_ForgetsTheFailuresOfThatAddress()
    {
        var throttle = new SignInThrottle(_clock);
        for (var i = 0; i < SignInThrottle.PerAddress; i++) throttle.TryStart("ann", Address(1));
        throttle.Succeeded("ann", Address(1));
        Assert.True(throttle.TryStart("ann", Address(1)));
    }

    [Theory]
    [InlineData("Password1234", true)]        // a word everybody tries, and little else
    [InlineData("noise2quite2026", true)]
    [InlineData("Christine2026", true)]       // the name of the account
    [InlineData("QWERTY123456", true)]        // in the list, whatever the capitals
    [InlineData("1q2w3e4r5t6y", true)]
    [InlineData("aaaaaaaaaaaabbbb", true)]
    [InlineData("correct horse battery", false)]
    [InlineData("christine aime les avions", false)]
    [InlineData("vK3x9pQz71mt", false)]
    public void EasyPasswords_AreFound(string password, bool tooEasy)
        => Assert.Equal(tooEasy, PasswordRules.IsTooEasy(password, "christine", "chris@example.com"));
}

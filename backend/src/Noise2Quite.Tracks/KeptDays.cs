namespace Noise2Quite.Tracks;

/// <summary>The past that is kept: the calendar month of today and the one before. The site and the agent both ask here.</summary>
public static class KeptDays
{
    /// <summary>The first day of last month.</summary>
    public static DateOnly First(DateOnly today) => new DateOnly(today.Year, today.Month, 1).AddMonths(-1);

    /// <summary>How many days back that is: 28 to 61.</summary>
    public static int Back(DateOnly today) => today.DayNumber - First(today).DayNumber;

    /// <summary>
    /// When this UTC day goes: with its month, two months later. The last day of a month goes with the next one,
    /// because a day in Belgium starts in the UTC day before. One day more, for the airports west of Greenwich.
    /// </summary>
    public static DateTime Until(DateOnly day)
    {
        var next = day.AddDays(1);
        return new DateOnly(next.Year, next.Month, 1).AddMonths(2).AddDays(1).ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc);
    }

    /// <summary>From now until then, for a document of the database.</summary>
    public static int SecondsLeft(DateOnly day, TimeProvider? time) => Seconds(Until(day), time);

    internal static int Seconds(DateTime end, TimeProvider? time)
        => Math.Max(1, (int)(end - (time ?? TimeProvider.System).GetUtcNow().UtcDateTime).TotalSeconds);

    /// <summary>A day saved with an earlier end (31 days, until the agent 0.11) is given this one, in the last days before it goes.</summary>
    public static bool EndsTooSoon(DateOnly day, long writtenUtc, int ttl, TimeProvider? time)
    {
        var left = writtenUtc + ttl - (time ?? TimeProvider.System).GetUtcNow().ToUnixTimeSeconds();
        return left < 4 * 86400 && SecondsLeft(day, time) > left + 86400;
    }
}

using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Forecast;

/// <summary>How the forecast is made and told. Changed in /admin/forecast, where each value can be tried on the past days.</summary>
/// <param name="BlockHours">Hours told together. Hour by hour, the level was right only one time in two during the day (30 days, December 2026).</param>
/// <param name="CalmBelow">Fewer aircraft heard than this during a block is calm.</param>
/// <param name="BusyFrom">This many or more is busy.</param>
/// <param name="LearnDays">Past days learned from: long enough to see every wind, short enough to follow the timetable of the season.</param>
/// <param name="MinDays">Without that many days of past, there is nothing usual.</param>
/// <param name="SameWeekday">The same day of the week counts as much as this many other days.</param>
/// <param name="MinMoves">With fewer movements in one runway direction, what a station hears of it is not known.</param>
/// <param name="Unlikely">A direction less likely than this does not prevent a forecast when its past is not known.</param>
/// <param name="Sure">From this chance or share, one runway direction, or takeoffs or landings, is told alone.</param>
/// <param name="WindPull">Supposed before any data: how much each knot of head wind pulls towards a runway direction.</param>
/// <param name="WindTrust">How much data it takes to change that supposition. Too low, weeks with the wind on one side only teach the opposite of what aircraft do.</param>
/// <param name="ScoredFrom">First hour that counts in the score: the nights are always calm and would flatter it.</param>
/// <param name="ShownPast">Past days shown beside their forecast.</param>
public sealed record ForecastSettings(
    int BlockHours = 3, int CalmBelow = 5, int BusyFrom = 15, int LearnDays = 60, int MinDays = 7, double SameWeekday = 3, int MinMoves = 20,
    double Unlikely = 0.2, double Sure = 0.75, double WindPull = 0.3, double WindTrust = 5, int ScoredFrom = 6, int ShownPast = 7) : IKnobs
{
    public ForecastSettings() : this(BlockHours: 3) { }

    public static string Key => "forecast-settings";

    /// <summary>Lengths of a block that divide a day.</summary>
    private static readonly int[] Lengths = [1, 2, 3, 4, 6];

    public static IReadOnlyList<Knob> Knobs { get; } =
    [
        new("blockHours", 1, 6, 1), new("calmBelow", 1, 40, 1), new("busyFrom", 2, 80, 1),
        new("learnDays", 7, 120, 1), new("minDays", 3, 28, 1), new("sameWeekday", 1, 10, 0.5), new("minMoves", 0, 200, 5),
        new("windPull", 0, 1, 0.05), new("windTrust", 0.5, 50, 0.5), new("unlikely", 0, 0.5, 0.05), new("sure", 0.5, 1, 0.05),
        new("scoredFrom", 0, 18, 1), new("shownPast", 1, 28, 1),
    ];

    public string? Conflict()
        => !Lengths.Contains(BlockHours) ? "A block lasts 1, 2, 3, 4 or 6 hours."
         : BusyFrom <= CalmBelow         ? "Busy must start above calm."
         : MinDays > LearnDays           ? "It cannot need more days than it learns from."
         : null;

    /// <summary>What changes the forecast itself, and not only the words that tell it.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public string Rules => FormattableString.Invariant($"b{BlockHours}l{LearnDays}d{MinDays}w{SameWeekday}m{MinMoves}u{Unlikely}p{WindPull}t{WindTrust}");

    /// <param name="hours">Length of the block: a forecast frozen with another length is judged in proportion.</param>
    public Busy LevelOf(int passes, int hours)
    {
        var scaled = (double)passes * BlockHours / hours;
        return scaled < CalmBelow ? Busy.Calm : scaled < BusyFrom ? Busy.Medium : Busy.Busy;
    }
}

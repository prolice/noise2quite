using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <param name="Passes">Aircraft whose loudest second reaches this level. Null: the station only counts louder ones.</param>
/// <param name="Minutes">Time at or above this level, all aircraft together.</param>
public sealed record NoiseAbove(int Level_dB, int? Passes, double Minutes);

/// <summary>A time without any aircraft counted, in Unix seconds. Not a silence: only aircraft are known.</summary>
public sealed record NoiseCalm(long FromUtc, long ToUtc);

/// <summary>One night at one station, from 23:00 to 07:00 at the airport.</summary>
/// <param name="Evening">The day it starts.</param>
/// <param name="Recorded">Share with traffic data, 0 to 1.</param>
/// <param name="Leq_dB">Mean level over the time with data. Null when no aircraft was heard.</param>
/// <param name="Passes">Those whose loudest second is in the night, in time order.</param>
/// <param name="Calm">The longest one. A time without data ends it.</param>
/// <param name="QuietHours">Hours with data from end to end, and no aircraft at all.</param>
public sealed record NightNoise(
    string PointId, DateOnly Evening, long FromUtc, long ToUtc, double Recorded, double? Leq_dB,
    IReadOnlyList<NoiseAbove> Above, IReadOnlyList<NoisePass> Passes, NoiseCalm? Calm, int QuietHours, IReadOnlyList<HistoryGap> Gaps);

/// <param name="Nights">Evenings of the nights that can be asked, the last one first.</param>
/// <param name="Night">Null when the one asked is not among them.</param>
public sealed record StationNights(IReadOnlyList<DateOnly> Nights, NightNoise? Night);

/// <summary>What is counted aircraft by aircraft, from the noise already computed.</summary>
public static class NoiseEvents
{
    public static readonly int[] Levels = [60, 65, 70];

    /// <summary>As in <see cref="NoisePassTracker"/>: not heard for longer, an aircraft is gone.</summary>
    private const int SamePassSeconds = 30;

    /// <param name="parts">In time order, and together at least as long as the night.</param>
    /// <param name="passLevelDb">From which level the station counts a pass.</param>
    public static NightNoise Night(DateOnly evening, long fromUtc, long toUtc, IReadOnlyList<StationNoise> parts, double passLevelDb)
    {
        var all    = Join(parts.Select(p => p.Levels.Passes).ToList());
        var passes = all.Where(p => Unix(p.LoudestUtc) >= fromUtc && Unix(p.LoudestUtc) < toUtc).ToList();
        var gaps   = Merge(parts.SelectMany(p => p.Gaps).Select(g => (g.FromUtc, g.ToUtc)), fromUtc, toUtc);
        var known  = toUtc - fromUtc - gaps.Sum(g => g.To - g.From);

        var (energy, above) = (0.0, new int[Levels.Length]);
        foreach (var part in parts)
            foreach (var run in part.Runs)
                for (var i = 0; i < run.Lp_dB.Count; i++)
                {
                    var utc = part.FromUtc + run.First + i;
                    if (utc < fromUtc || utc >= toUtc) continue;
                    energy += Math.Pow(10, run.Lp_dB[i] / 10);
                    for (var l = 0; l < Levels.Length; l++) if (run.Lp_dB[i] >= Levels[l]) above[l]++;
                }

        // An aircraft that is loudest just before the night is not counted in it, but it is heard.
        var busy  = Merge(all.Select(p => (Unix(p.StartUtc), End(p))).Concat(gaps), fromUtc, toUtc);
        var calm  = Between(busy, fromUtc, toUtc).OrderByDescending(c => c.To - c.From).Cast<(long From, long To)?>().FirstOrDefault();
        var quiet = 0;
        for (var hour = fromUtc; hour + 3600 <= toUtc; hour += 3600)
            if (!busy.Any(b => b.From < hour + 3600 && b.To > hour)) quiet++;

        return new NightNoise(parts[0].PointId, evening, fromUtc, toUtc, Math.Round(known / (double)(toUtc - fromUtc), 3),
            energy > 0 && known > 0 ? Math.Round(10 * Math.Log10(energy / known), 1) : null,
            Levels.Select((level, l) => new NoiseAbove(level, passLevelDb > level ? null : passes.Count(p => p.Lmax_dB >= level), Math.Round(above[l] / 60.0, 1))).ToList(),
            passes, calm is { } c ? new NoiseCalm(c.From, c.To) : null, quiet, gaps.Select(g => new HistoryGap(g.From, g.To)).ToList());
    }

    /// <summary>An aircraft heard across the end of a part is one pass, as in joinPasses of noise-report.ts.</summary>
    public static List<NoisePass> Join(IReadOnlyList<IReadOnlyList<NoisePass>> parts)
    {
        var all = new List<NoisePass>();
        foreach (var part in parts)
        {
            var before = all.Count;
            foreach (var p in part)
            {
                var i = before == 0 ? -1 : all.FindLastIndex(before - 1, b => b.Icao24 == p.Icao24);
                if (i < 0 || Unix(p.StartUtc) - End(all[i]) is < 0 or > SamePassSeconds) { all.Add(p); continue; }
                var (b, loudest) = (all[i], p.Lmax_dB > all[i].Lmax_dB ? p : all[i]);
                all[i] = loudest with
                {
                    Callsign = b.Callsign ?? p.Callsign, StartUtc = b.StartUtc, DurationSeconds = (int)(End(p) - Unix(b.StartUtc)),
                    Sel_dB   = Math.Round(10 * Math.Log10(Math.Pow(10, b.Sel_dB / 10) + Math.Pow(10, p.Sel_dB / 10)), 1),
                };
            }
        }
        return all.OrderBy(p => p.LoudestUtc).ToList();
    }

    /// <summary>In order, without overlap, cut to the period.</summary>
    private static List<(long From, long To)> Merge(IEnumerable<(long From, long To)> times, long from, long to)
    {
        var merged = new List<(long From, long To)>();
        foreach (var (a, b) in times.Select(t => (From: Math.Max(from, t.From), To: Math.Min(to, t.To))).Where(t => t.To > t.From).OrderBy(t => t.From))
            if (merged.Count > 0 && a <= merged[^1].To) merged[^1] = (merged[^1].From, Math.Max(merged[^1].To, b));
            else merged.Add((a, b));
        return merged;
    }

    private static IEnumerable<(long From, long To)> Between(List<(long From, long To)> busy, long from, long to)
    {
        foreach (var (a, b) in busy)
        {
            if (a > from) yield return (from, a);
            from = b;
        }
        if (to > from) yield return (from, to);
    }

    private static long End(NoisePass p) => Unix(p.StartUtc) + p.DurationSeconds;
    private static long Unix(DateTime utc) => (long)Math.Floor((utc - DateTime.UnixEpoch).TotalSeconds);
}

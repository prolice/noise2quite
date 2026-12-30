using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Forecast;

/// <summary>How busy a station is during three hours.</summary>
public enum Busy { Calm, Medium, Busy }

/// <summary>Three hours of a day.</summary>
/// <param name="Wind">Null when no weather forecast covers these hours.</param>
/// <param name="First">Chance, 0 to 1, that the first direction of the runway is used.</param>
public sealed record BlockWind(HourWind? Wind, double First);

/// <param name="Arrivals">Expected to be heard.</param>
/// <param name="Others">Local flights and overflights.</param>
public sealed record BlockNoise(double Arrivals, double Departures, double Others)
{
    public int Passes => (int)Math.Round(Arrivals + Departures + Others, MidpointRounding.AwayFromZero);
}

/// <param name="IssuedUtc">Of the last weather bulletin used. Null: none.</param>
/// <param name="Rebuilt">Made afterwards, with the weather bulletin of that time and only the days before.</param>
/// <param name="Winds">Wind expected for each hour: enough to make it again with other settings.</param>
/// <param name="Rules">Settings it was made with, see <see cref="ForecastSettings.Rules"/>.</param>
public sealed record DayForecast(long MadeUtc, long? IssuedUtc, bool Rebuilt, BlockWind[] Blocks, Dictionary<string, BlockNoise?[]> Stations, HourWind?[]? Winds = null, string? Rules = null)
{
    [System.Text.Json.Serialization.JsonIgnore] public int BlockHours => 24 / Blocks.Length;
}

/// <summary>
/// The usual traffic of the hour, put on the runway direction that the forecast wind asks for, and what each station
/// usually hears of it. No timetable is known: a day unlike the others is not foreseen.
/// </summary>
public static class Forecaster
{
    /// <param name="past">Days before this one only.</param>
    /// <param name="series">Of each station as it is today, by its number.</param>
    /// <param name="windAt">Wind forecast for an hour of the day.</param>
    public static DayForecast? Make(DateOnly date, IReadOnlyList<(DateOnly Date, DayTraffic Traffic)> past, IReadOnlyDictionary<string, string> series,
        double runwayDeg, Func<int, HourWind?> windAt, long madeUtc, long? issuedUtc, bool rebuilt, ForecastSettings? with = null)
    {
        var rules = with ?? new();
        var (length, minMoves, unlikely) = (rules.BlockHours, rules.MinMoves, rules.Unlikely);
        past = past.Where(p => p.Date < date && p.Date >= date.AddDays(-rules.LearnDays)).ToList();
        if (past.Count < rules.MinDays) return null;
        var choice = RunwayChoice.Fit(past.Select(p => p.Traffic), runwayDeg, rules.WindPull, rules.WindTrust);
        double Weight(DateOnly d) => d.DayOfWeek == date.DayOfWeek ? rules.SameWeekday : 1;
        // Mean of the days that know this hour, by kind of movement.
        double Usual(int hour, int kind)
        {
            double sum = 0, weights = 0;
            foreach (var (d, t) in past)
                if (t.Known[hour]) { sum += Weight(d) * (t.Moves[hour][kind] + t.Moves[hour][kind + 2]); weights += Weight(d); }
            return weights > 0 ? sum / weights : 0;
        }
        var usual = Enumerable.Range(0, 24).Select(h => (Arrivals: Usual(h, 0), Departures: Usual(h, 1))).ToArray();
        var winds = Enumerable.Range(0, 24).Select(windAt).ToArray();
        var first = winds.Select(w => w is null ? choice.Usual : choice.First(w.Along(runwayDeg))).ToArray();

        var blocks = Enumerable.Range(0, 24 / length).Select(b =>
        {
            var hours = Enumerable.Range(b * length, length).ToList();
            var known = hours.Select(h => winds[h]).OfType<HourWind>().ToList();
            return new BlockWind(known.Count < length ? null : new(known.Average(w => w.East), known.Average(w => w.North)), hours.Average(h => first[h]));
        }).ToArray();

        var stations = new Dictionary<string, BlockNoise?[]>();
        foreach (var (id, name) in series)
        {
            var days = past.Where(p => p.Traffic.Stations.TryGetValue(id, out var s) && s.Series == name).Select(p => (p.Traffic, Heard: p.Traffic.Stations[id])).ToList();
            if (days.Count < rules.MinDays) continue;
            var moves = Enumerable.Range(0, DayTraffic.Flows).Select(f => days.Sum(d => d.Traffic.Moves.Sum(h => h[f]))).ToArray();
            var share = moves.Select((n, f) => n == 0 ? 0 : (double)days.Sum(d => d.Heard.Flows[f]) / n).ToArray();
            stations[id] = blocks.Select((block, b) =>
            {
                if (block.First > unlikely && (moves[0] < minMoves || moves[1] < minMoves) || 1 - block.First > unlikely && (moves[2] < minMoves || moves[3] < minMoves)) return null;
                double arrivals = 0, departures = 0, others = 0;
                for (var h = b * length; h < (b + 1) * length; h++)
                {
                    arrivals   += usual[h].Arrivals   * (first[h] * share[0] + (1 - first[h]) * share[2]);
                    departures += usual[h].Departures * (first[h] * share[1] + (1 - first[h]) * share[3]);
                    others     += days.Average(d => (double)d.Heard.OtherHours[h]);
                }
                return new BlockNoise(Math.Round(arrivals, 2), Math.Round(departures, 2), Math.Round(others, 2));
            }).ToArray();
        }
        return stations.Count == 0 ? null : new DayForecast(madeUtc, issuedUtc, rebuilt, blocks, stations, winds, rules.Rules);
    }

    /// <summary>What a station heard, by block. Null where a part of the traffic was not received.</summary>
    public static int?[] Heard(DayTraffic day, StationTraffic station, int blockHours) => Enumerable.Range(0, 24 / blockHours).Select(b =>
        Enumerable.Range(b * blockHours, blockHours) is var hours && hours.All(h => day.Known[h]) ? hours.Sum(h => station.Hours[h]) : (int?)null).ToArray();
}

/// <summary>Which direction of the runway is used, from the wind along it: learned from the past hours (logistic regression).</summary>
/// <param name="Usual">Part of the first direction in all the movements: the answer without a wind.</param>
public sealed record RunwayChoice(double At0, double PerKnot, double Usual)
{
    public double First(double alongKt) => 1 / (1 + Math.Exp(-(At0 + PerKnot * alongKt)));

    /// <summary>The hours with traffic and a known wind: the wind along the runway, and the movements in each direction.</summary>
    public static List<(double Wind, int First, int Second)> Hours(IEnumerable<DayTraffic> days, double runwayDeg)
        => days.SelectMany(d => Enumerable.Range(0, 24).Where(h => d.Wind[h] is not null)
            .Select(h => (Wind: d.Wind[h]!.Along(runwayDeg), First: d.Moves[h][0] + d.Moves[h][1], Second: d.Moves[h][2] + d.Moves[h][3]))).Where(h => h.First + h.Second > 0).ToList();

    /// <param name="prior">What is supposed before any data: an aircraft takes off and lands against the wind.</param>
    /// <param name="weak">Weight of that supposition.</param>
    public static RunwayChoice Fit(IEnumerable<DayTraffic> days, double runwayDeg, double prior, double weak)
    {
        var hours = Hours(days, runwayDeg);
        double a = 0, b = prior;
        for (var turn = 0; turn < 50; turn++)
        {
            double ga = -weak * a, gb = -weak * (b - prior), aa = weak, ab = 0, bb = weak;
            foreach (var (wind, first, second) in hours)
            {
                var n = first + second;
                var p = 1 / (1 + Math.Exp(-(a + b * wind)));
                var v = n * p * (1 - p);
                ga += first - n * p; gb += (first - n * p) * wind;
                aa += v; ab += v * wind; bb += v * wind * wind;
            }
            var det = aa * bb - ab * ab;
            var (da, db) = ((bb * ga - ab * gb) / det, (aa * gb - ab * ga) / det);
            var step = Math.Min(1, 1 / Math.Max(Math.Abs(da), 5 * Math.Abs(db)));   // Newton can jump too far at the start
            (a, b) = (a + step * da, b + step * db);
            if (Math.Abs(da) + Math.Abs(db) < 1e-6) break;
        }
        var all = hours.Sum(h => h.First + h.Second);
        return new RunwayChoice(a, b, all == 0 ? 0.5 : (double)hours.Sum(h => h.First) / all);
    }
}

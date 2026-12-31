using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Forecast;

/// <param name="Right">Share of the blocks with the right level, 0 to 1.</param>
public sealed record TrialShare(string Name, double Right, int Checks);
/// <param name="Matrix">What was told (row) and what was heard (column): calm, medium, busy.</param>
/// <param name="Off">Mean difference, in aircraft, between what was told and what was heard, whatever the sign.</param>
/// <param name="ByBlock">Named by its first hour.</param>
/// <param name="Curve">Chance of the first runway direction for each knot of wind along it, from -<see cref="ForecastArchive.CurveKt"/> to +<see cref="ForecastArchive.CurveKt"/>.</param>
/// <param name="Tomorrow">Null when it cannot be made with these settings.</param>
public sealed record TrialSide(double Right, double Opposite, int Checks, double Off, int[][] Matrix, IReadOnlyList<TrialShare> ByBlock,
    IReadOnlyList<TrialShare> ByStation, IReadOnlyList<TrialShare> ByDay, IReadOnlyList<double> Curve, ForecastDayAnswer? Tomorrow);
/// <summary>Hours of the past days with about this wind along the runway, and the movements in each direction.</summary>
public sealed record WindHours(double Kt, int Hours, int First, int Second);
/// <param name="Days">Past days that both settings can forecast: the two are compared on the same ones.</param>
/// <param name="Usual">Share right when the wind is ignored, with the settings tried: what the wind brings.</param>
public sealed record ForecastTrial(int Days, TrialSide? Before, TrialSide? After, double? Usual, RunwayPlace Runway, IReadOnlyList<WindHours> Winds, IReadOnlyList<ForecastStation> Stations);
public sealed record SweepPoint(double Value, double Right, double Opposite, int Checks);

/// <summary>The forecasts of the past days made again with other settings, each with the wind expected the evening before and the earlier days only. Nothing is saved.</summary>
public sealed partial class ForecastArchive
{
    public const int CurveKt = 20;
    private const int SweepPoints = 9;

    private sealed record Bench(List<(DateOnly Date, DayTraffic Traffic)> Past, List<(DateOnly Date, HourWind?[] Winds)> Days, DateOnly Tomorrow, HourWind?[]? TomorrowWinds,
        Dictionary<string, string> Series, List<ForecastStation> Stations, Runway Runway);

    private async Task<Bench?> BenchAsync(CancellationToken ct)
    {
        var icao = airports.Current.Icao;
        if (MainRunway() is not { } runway || await LatestAsync(again: false, ct) is null) return null;
        var today    = TrackHistoryService.DateAt(airports.Current, history.Now);
        var first    = Id(today.AddDays(-ReadDays - (int)ForecastSettings.Knobs.First(k => k.Name == "learnDays").Max));
        var rows     = await db.ForecastDays.AsNoTracking().Where(d => d.Airport == icao && string.Compare(d.Date, first) >= 0 && d.Observed != null).OrderBy(d => d.Date).ToListAsync(ct);
        var past     = rows.Select(r => (Date: DateOnly.ParseExact(r.Date, "yyyy-MM-dd"), Row: r)).Where(d => d.Date < today).ToList();
        var stations = Stations();
        return new Bench(past.Select(d => (d.Date, JsonSerializer.Deserialize<DayTraffic>(d.Row.Observed!)!)).ToList(),
            past.Where(d => d.Date >= today.AddDays(-ReadDays) && d.Row.Forecast is not null).Select(d => (d.Date, JsonSerializer.Deserialize<DayForecast>(d.Row.Forecast!)!.Winds))
                .Where(d => d.Winds is not null).Select(d => (d.Date, d.Winds!)).ToList(),
            today.AddDays(1), state.Tomorrow.GetValueOrDefault(icao), stations.ToDictionary(p => p.Id, p => points.SeriesOf(icao, p)),
            stations.Select(p => new ForecastStation(p.Id, p.Name, p.Lat, p.Lon)).ToList(), runway);
    }

    private static Dictionary<DateOnly, ForecastDayAnswer> Replay(Bench b, ForecastSettings with, bool wind = true)
        => b.Days.Select(d => (d.Date, Made: Forecaster.Make(d.Date, b.Past, b.Series, b.Runway.Bearing, h => wind ? d.Winds[h] : null, 0, null, true, with)))
            .Where(d => d.Made is not null).ToDictionary(d => d.Date, d => Answer(d.Date, d.Made!, b.Past.First(p => p.Date == d.Date).Traffic, b.Series.Keys, b.Runway, with));

    private static double Share(IReadOnlyCollection<ForecastCell> cells) => cells.Count == 0 ? 0 : Math.Round((double)cells.Count(c => c.Level == c.HeardLevel) / cells.Count, 4);

    private static TrialSide Side(Bench b, ForecastSettings with, IReadOnlyList<ForecastDayAnswer> days)
    {
        var cells  = days.SelectMany(d => Scored(d, with)).ToList();
        var known  = (ForecastCell c) => c.Level is not null && c.HeardLevel is not null;
        var matrix = Enum.GetNames<Busy>().Select(told => Enum.GetNames<Busy>().Select(heard => cells.Count(c => c.Level == told && c.HeardLevel == heard)).ToArray()).ToArray();
        TrialShare Of(string name, IEnumerable<ForecastCell> part) { var all = part.Where(known).ToList(); return new(name, Share(all), all.Count); }
        var choice = RunwayChoice.Fit(b.Past.Where(p => p.Date >= b.Tomorrow.AddDays(-with.LearnDays)).Select(p => p.Traffic), b.Runway.Bearing, with.WindPull, with.WindTrust);
        var next   = Forecaster.Make(b.Tomorrow, b.Past, b.Series, b.Runway.Bearing, h => b.TomorrowWinds?[h], 0, null, false, with);
        return new TrialSide(Share(cells), cells.Count == 0 ? 0 : Math.Round((double)cells.Count(Opposite) / cells.Count, 4), cells.Count,
            cells.Count == 0 ? 0 : Math.Round(cells.Average(c => Math.Abs(c.Passes!.Value - c.Heard!.Value)), 2), matrix,
            Enumerable.Range(0, 24 / with.BlockHours).Select(i => Of($"{i * with.BlockHours}", days.SelectMany(d => d.Stations.Values.Select(s => s[i])))).ToList(),
            b.Stations.Select(s => Of(s.Id, days.Where(d => d.Stations.ContainsKey(s.Id)).SelectMany(d => d.Stations[s.Id].Where((_, i) => i * d.BlockHours >= with.ScoredFrom)))).Where(s => s.Checks > 0).ToList(),
            days.OrderBy(d => d.Date, StringComparer.Ordinal).Select(d => Of(d.Date, Scored(d, with))).ToList(),
            Enumerable.Range(-CurveKt, 2 * CurveKt + 1).Select(kt => Math.Round(choice.First(kt), 4)).ToList(),
            next is null ? null : Answer(b.Tomorrow, next, null, b.Series.Keys, b.Runway, with));
    }

    /// <summary>Null without a week of past.</summary>
    public async Task<ForecastTrial?> TryAsync(ForecastSettings tried, CancellationToken ct)
    {
        await state.Trials.WaitAsync(ct);
        try
        {
            if (await BenchAsync(ct) is not { } b) return null;
            var used = await settings.GetAsync<ForecastSettings>(ct);
            var (before, after, calm) = (Replay(b, used), Replay(b, tried), Replay(b, tried, wind: false));
            var both  = before.Keys.Intersect(after.Keys).ToList();
            var winds = RunwayChoice.Hours(b.Past.Where(p => p.Date >= b.Tomorrow.AddDays(-tried.LearnDays)).Select(p => p.Traffic), b.Runway.Bearing)
                .GroupBy(h => 2 * Math.Round(h.Wind / 2)).OrderBy(g => g.Key).Select(g => new WindHours(g.Key, g.Count(), g.Sum(h => h.First), g.Sum(h => h.Second))).ToList();
            return new ForecastTrial(both.Count, both.Count == 0 ? null : Side(b, used, both.Select(d => before[d]).ToList()), both.Count == 0 ? null : Side(b, tried, both.Select(d => after[d]).ToList()),
                both.Count == 0 ? null : Share(both.Where(calm.ContainsKey).SelectMany(d => Scored(calm[d], tried)).ToList()),
                PlaceOf(b.Runway), winds, b.Stations);
        }
        finally { state.Trials.Release(); }
    }

    /// <summary>The score for several values of one setting, the others as tried. Null for a setting that does not exist, or without past.</summary>
    public async Task<IReadOnlyList<SweepPoint>?> SweepAsync(ForecastSettings tried, string name, CancellationToken ct)
    {
        if (ForecastSettings.Knobs.FirstOrDefault(k => k.Name == name) is not { } knob) return null;
        await state.Trials.WaitAsync(ct);
        try
        {
            if (await BenchAsync(ct) is not { } b) return null;
            var steps  = (int)Math.Round((knob.Max - knob.Min) / knob.Step);
            var values = Enumerable.Range(0, SweepPoints).Select(i => Math.Round(knob.Min + Math.Round((double)i * steps / (SweepPoints - 1)) * knob.Step, 4)).Distinct();
            var found  = new List<SweepPoint>();
            foreach (var value in values)
            {
                ct.ThrowIfCancellationRequested();
                if (SettingStore.With(tried, name, value) is not { } with) continue;
                var cells = Replay(b, with).Values.SelectMany(d => Scored(d, with)).ToList();
                if (cells.Count > 0) found.Add(new SweepPoint(value, Share(cells), Math.Round((double)cells.Count(Opposite) / cells.Count, 4), cells.Count));
            }
            return found;
        }
        finally { state.Trials.Release(); }
    }
}

using System.Globalization;
using System.Text.RegularExpressions;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>The weather of a past day, from the text of its METARs.</summary>
public static partial class PastWeather
{
    [GeneratedRegex(@"\s(TEMPO|BECMG|NOSIG|RMK)\b.*$", RegexOptions.Singleline)] private static partial Regex Forecast();
    [GeneratedRegex(@"^Q(\d{4})$")]                                       private static partial Regex Pressure();
    [GeneratedRegex(@"^(M?\d{2})/(M?\d{2})$")]                            private static partial Regex Temperatures();
    [GeneratedRegex(@"^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)$")]   private static partial Regex Wind();
    [GeneratedRegex(@"^(\d{4})(?:NDV)?$")]                                private static partial Regex Visibility();
    [GeneratedRegex(@"^(?:(?:FEW|SCT|BKN|OVC|VV)(?:\d{3}|///)(?:CB|TCU)?|NSC|NCD|SKC|CLR)$")] private static partial Regex Cloud();
    [GeneratedRegex(@"^(?:\+|-|VC)?(?:TS|(?:MI|BC|PR|DR|BL|SH|TS|FZ)?(?:DZ|RA|SN|SG|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS)+)$")]
    private static partial Regex Phenomenon();

    private const double MetresPerMile = 1609.344;

    /// <summary>Everything that the report says, as for the live weather. What it does not say stays empty.</summary>
    public static MetarObservation Observe(string icao, WeatherReport report)
    {
        // What follows is a forecast or a remark, not an observation.
        var words  = Forecast().Replace(report.Metar.Trim(), "").Split(' ', StringSplitOptions.RemoveEmptyEntries);
        var wind   = First(words, Wind());
        var temp   = First(words, Temperatures());
        var clear  = words.Contains("CAVOK");
        var metres = clear ? 9999 : First(words, Visibility()) is { } v ? int.Parse(v.Groups[1].Value) : (int?)null;
        var clouds = clear ? "CAVOK" : Joined(words, Cloud());
        var unit   = wind?.Groups[4].Value == "MPS" ? 1 / 0.514444 : 1;

        var observed = MetarObservation.FromApiRow(new MetarApiRow
        {
            IcaoId   = icao,
            RawOb    = report.Metar,
            Temp     = temp is null ? null : Degrees(temp.Groups[1].Value),
            Dewp     = temp is null ? null : Degrees(temp.Groups[2].Value),
            Altim    = First(words, Pressure())?.Groups[1].Value,
            Wdir     = wind?.Groups[1].Value,
            Wspd     = Knots(wind?.Groups[2].Value, unit),
            Wgst     = Knots(wind?.Groups[3].Value, unit),
            // Statute miles, like the source of the live weather, where 10 km or more is "6+"
            Visib    = metres is not { } m ? null : m == 9999 ? "6+" : (m / MetresPerMile).ToString("0.##", CultureInfo.InvariantCulture),
            WxString = Joined(words, Phenomenon()),
            Clouds   = clouds,
            ObsTime  = new DateTimeOffset(report.Utc, TimeSpan.Zero).ToUnixTimeSeconds(),
            FlightCategory = Category(metres, clouds),
        }, default);
        // Without a word about the sky, it is not known to be clear.
        return observed.Clouds is null && observed.WxString is null ? observed with { WeatherLabel = null, WeatherIcon = null } : observed;
    }

    /// <summary>The reports that say something.</summary>
    public static List<MetarObservation> Observe(string icao, IEnumerable<WeatherReport> reports)
        => reports.Select(r => Observe(icao, r)).Where(o => o.Temp is not null || o.Wspd is not null || o.Altim is not null).ToList();

    public static Meteo Read(string metar) => Observe("", new WeatherReport(DateTime.UnixEpoch, metar)).ToMeteo();

    /// <summary>The last report before this instant, else the first one after it. Empty when there is none.</summary>
    public static Meteo At(IReadOnlyList<WeatherReport> reports, DateTime utc)
        => (reports.LastOrDefault(r => r.Utc <= utc) ?? reports.FirstOrDefault()) is { } report ? Read(report.Metar) : new Meteo();

    /// <summary>
    /// What each half hour of a period has: 2, a report with the temperature, the humidity and the pressure that the
    /// noise needs; 1, a report that lacks one of them; 0, no report. EBCI sends one at 20 and one at 50.
    /// </summary>
    public static string HalfHours(IEnumerable<WeatherReport> reports, long fromUtc, long toUtc)
    {
        const int half = 1800;
        var signs = Enumerable.Repeat('0', (int)((toUtc - fromUtc) / half)).ToArray();
        foreach (var report in reports)
        {
            var seconds = new DateTimeOffset(report.Utc, TimeSpan.Zero).ToUnixTimeSeconds() - fromUtc;
            if (seconds < 0 || seconds / half >= signs.Length) continue;
            var sign = Read(report.Metar) is { Temperature_C: not null, RelativeHumidity_pct: not null, Qnh_hPa: not null } ? '2' : '1';
            if (sign > signs[seconds / half]) signs[seconds / half] = sign;     // a special report can come between two others
        }
        return new string(signs);
    }

    /// <summary>Usual limits: ceiling below 500, 1,000 and 3,000 ft, visibility below 1, 3 and 5 miles.</summary>
    private static string? Category(int? metres, string? clouds)
    {
        if (metres is null && clouds is null) return null;
        var miles   = metres is { } m and < 9999 ? m / MetresPerMile : double.MaxValue;
        var ceiling = (clouds ?? "").Split(' ').Where(c => c.StartsWith("BKN") || c.StartsWith("OVC") || c.StartsWith("VV"))
            .Select(c => int.TryParse(c.AsSpan(c.StartsWith("VV") ? 2 : 3, 3), out var feet) ? feet * 100 : int.MaxValue)
            .DefaultIfEmpty(int.MaxValue).Min();
        return ceiling < 500 || miles < 1 ? "LIFR" : ceiling < 1000 || miles < 3 ? "IFR" : ceiling <= 3000 || miles <= 5 ? "MVFR" : "VFR";
    }

    private static Match? First(string[] words, Regex form) => words.Select(w => form.Match(w)).FirstOrDefault(m => m.Success);

    private static string? Joined(string[] words, Regex form)
        => string.Join(' ', words.Where(w => form.IsMatch(w))) is { Length: > 0 } text ? text : null;

    private static string? Knots(string? speed, double unit)
        => string.IsNullOrEmpty(speed) ? null : Math.Round(int.Parse(speed) * unit).ToString(CultureInfo.InvariantCulture);

    private static double Degrees(string text) => text[0] == 'M' ? -int.Parse(text[1..]) : int.Parse(text);
}

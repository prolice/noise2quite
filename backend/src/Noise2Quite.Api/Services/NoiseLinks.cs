using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>Which aircraft make the noise of a day: the passes heard at the stations, joined with the flights.</summary>
public static class NoiseLinks
{
    private const string Unknown = "?";

    public static NoiseDayLinks Of(DateOnly date, ActiveAirport airport, IReadOnlyList<FlightTrack> flights, IReadOnlyList<StationNoise> stations)
    {
        var (from, to) = TrackHistoryService.PeriodOf(airport, date);
        var flightOf   = Finder(flights);
        var zone       = TimeZoneInfo.FindSystemTimeZoneById(airport.Timezone.Length > 0 ? airport.Timezone : "UTC");
        int HourOf(DateTime utc) => TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(utc, DateTimeKind.Utc), zone).Hour;

        var today  = flights.Where(f => f.StartUtc >= from && f.StartUtc < to).ToList();
        var passes = stations.SelectMany(s => s.Levels.Passes).Select(p => (Pass: p, Flight: flightOf(p))).ToList();

        var hours = new NoiseHourLink[24];
        for (var h = 0; h < 24; h++)
            hours[h] = new NoiseHourLink(today.Count(f => HourOf(DateTimeOffset.FromUnixTimeSeconds(f.StartUtc).UtcDateTime) == h),
                passes.Where(p => HourOf(p.Pass.LoudestUtc) == h).Sum(p => Energy(p.Pass)));
        return new NoiseDayLinks(date, CosmosTrackStore.Version, stations.Count, today.Count,
            Shares(f => f.AircraftType ?? Unknown), Shares(f => Airline(f.Callsign)), Shares(f => f.Kind.ToString()), hours);

        List<NoiseShare> Shares(Func<FlightTrack, string> name)
        {
            var count = today.CountBy(name).ToDictionary();
            var heard = passes.GroupBy(p => p.Flight is { } f ? name(f) : Unknown).ToDictionary(g => g.Key, g => g.ToList());
            return count.Keys.Union(heard.Keys).Select(key => heard.TryGetValue(key, out var all)
                ? new NoiseShare(key, count.GetValueOrDefault(key), all.Count, all.Sum(p => Energy(p.Pass)), all.Max(p => p.Pass.Lmax_dB))
                : new NoiseShare(key, count.GetValueOrDefault(key), 0, 0, null)).OrderByDescending(s => s.Energy).ToList();
        }
    }

    /// <summary>The flight that a pass belongs to: the nearest in time of this aircraft.</summary>
    public static Func<NoisePass, FlightTrack?> Finder(IReadOnlyList<FlightTrack> flights)
    {
        var byAircraft = flights.ToLookup(f => f.Icao24, StringComparer.OrdinalIgnoreCase);
        return pass =>
        {
            var utc = new DateTimeOffset(DateTime.SpecifyKind(pass.LoudestUtc, DateTimeKind.Utc)).ToUnixTimeSeconds();
            // The estimated ends of a flight go beyond its record.
            return byAircraft[pass.Icao24].MinBy(f => utc < f.StartUtc ? f.StartUtc - utc : Math.Max(0, utc - f.EndUtc));
        };
    }

    /// <summary>Several days together.</summary>
    public static List<NoiseShare> Together(IEnumerable<NoiseShare> shares) => shares.GroupBy(s => s.Name)
        .Select(g => new NoiseShare(g.Key, g.Sum(s => s.Flights), g.Sum(s => s.Passes), g.Sum(s => s.Energy), g.Max(s => s.Lmax_dB)))
        .OrderByDescending(s => s.Energy).ToList();

    /// <summary>ICAO code of the airline: three letters before the flight number. A registration has none.</summary>
    public static string Airline(string? callsign)
        => callsign is { Length: >= 4 } && callsign.AsSpan(0, 3).IndexOfAnyExceptInRange('A', 'Z') < 0 && char.IsAsciiDigit(callsign[3]) ? callsign[..3] : "Private or other";

    private static double Energy(NoisePass pass) => Math.Pow(10, pass.Sel_dB / 10);
}

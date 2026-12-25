using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Follows each aircraft at each point, second after second, and says when it is gone.
/// Not thread-safe: <see cref="NoiseHistoryService"/> calls it under its lock.
/// </summary>
public sealed class NoisePassTracker
{
    /// <summary>A quieter aircraft is counted in the averages but is not worth a line of its own.</summary>
    public const double MinLmax_dB = 45;

    /// <summary>An aircraft that is not heard for longer than this is gone.</summary>
    private static readonly TimeSpan Gap = TimeSpan.FromSeconds(30);

    private sealed class Open
    {
        public required string Series;
        public string?  Callsign;
        public required StationSettings Settings;
        public DateTime Start, Last, Loudest;
        public double   Energy, Distance_m, Lmax_dB = double.MinValue;
    }

    private readonly Dictionary<(string Point, string Icao24), Open> _open = [];

    public void Add(string pointId, string series, DateTime utc, IReadOnlyList<AircraftNoiseContribution> heard, StationSettings settings)
    {
        foreach (var a in heard)
        {
            if (!_open.TryGetValue((pointId, a.Icao24), out var pass))
                _open[(pointId, a.Icao24)] = pass = new Open { Series = series, Settings = settings, Start = utc };
            pass.Last      = utc;
            pass.Callsign ??= a.Callsign;
            pass.Energy   += Math.Pow(10.0, a.Lp_dB / 10.0);
            if (a.Lp_dB <= pass.Lmax_dB) continue;
            (pass.Lmax_dB, pass.Loudest, pass.Distance_m) = (a.Lp_dB, utc, a.Distance_m);
        }
    }

    /// <summary>The passes that are over at this time, those too quiet left out.</summary>
    public List<(string Series, NoisePass Pass)> Ended(DateTime utc)
    {
        var ended = new List<(string, NoisePass)>();
        foreach (var ((_, icao24), pass) in _open.Where(o => utc - o.Value.Last > Gap).ToList().Select(o => { _open.Remove(o.Key); return o; }))
            if (pass.Lmax_dB >= pass.Settings.PassLevelDb && (pass.Last - pass.Start).TotalSeconds + 1 >= pass.Settings.PassSeconds)
                ended.Add((pass.Series, new NoisePass(
                    icao24, pass.Callsign, pass.Start, pass.Loudest, Math.Round(pass.Lmax_dB, 1),
                    Math.Round(10.0 * Math.Log10(pass.Energy), 1), Math.Round(pass.Distance_m),
                    (int)(pass.Last - pass.Start).TotalSeconds + 1)));
        return ended;
    }
}

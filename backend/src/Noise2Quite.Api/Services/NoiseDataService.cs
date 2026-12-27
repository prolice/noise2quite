using System.Text.RegularExpressions;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Loads noise_raw.csv once at startup and provides fast lookup by aircraft type.
///
/// Only sure matches are accepted: an ICAO designator listed in <see cref="CertifiedTypes"/>,
/// or a type name equal to one of the file, ignoring case, spaces and punctuation.
///
/// Multiple rows per type (different MTOW variants) are averaged in energy, so the
/// caller receives a single representative record.
/// </summary>
public sealed class NoiseDataService
{
    // Aggregated records keyed by normalised type string for O(1) lookup.
    private readonly Dictionary<string, AggregatedEntry> _byNormKey  = new(StringComparer.OrdinalIgnoreCase);
    // Averages by ICAO designator (A320 → all A320-2xx rows).
    private readonly Dictionary<string, AggregatedEntry> _byDesignator = new(StringComparer.OrdinalIgnoreCase);

    // Tables of the types that borrow those of another one.
    private readonly Dictionary<string, AnpAircraft> _substitutes = new(StringComparer.OrdinalIgnoreCase);

    private readonly ILogger<NoiseDataService> _log;

    public NoiseDataService(ILogger<NoiseDataService> log, ResourcePathResolver resolver)
    {
        _log = log;
        Load(resolver);
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Finds the certified levels of an ICAO designator (B738) or a type name (737-800).
    /// Null when there is no sure match.
    /// </summary>
    public NoiseDataResponse? Lookup(string? type)
    {
        if (string.IsNullOrWhiteSpace(type)) return null;
        var query = type.Trim();
        var entry = _byDesignator.GetValueOrDefault(query) ?? _byNormKey.GetValueOrDefault(Normalise(query));
        return entry is null ? null : ToResponse(entry);
    }

    /// <summary>
    /// Finds the certified levels from the registry: designator first, then model.
    /// Null when there is no sure match.
    /// </summary>
    public NoiseDataResponse? ForAircraft(string? designator, string? model)
    {
        if (designator is not null && _byDesignator.TryGetValue(designator.Trim(), out var entry))
            return ToResponse(entry);
        if (model is null) return null;

        var name = Normalise(model);
        foreach (var maker in new[] { "airbus", "boeing", "embraer" })
            if (name.StartsWith(maker, StringComparison.Ordinal)) name = name[maker.Length..];

        // Short names are ambiguous: 500 is a Cessna and a Hughes.
        return name.Length >= 5 && _byNormKey.TryGetValue(name, out entry) ? ToResponse(entry) : null;
    }

    /// <summary>
    /// Noise tables of an ICAO designator: its own ones in the directive, else those of the closest
    /// type, shifted by the difference between their certified levels, else those of a typical light
    /// aircraft of its class. Null when it has none of them.
    /// </summary>
    /// <param name="icaoClass">ICAO aircraft description, such as L1P.</param>
    public AnpAircraft? Tables(string? designator, string? icaoClass = null)
        => AnpAircraft.Find(designator)
        ?? (designator is null ? null : _substitutes.GetValueOrDefault(designator.Trim()))
        ?? (ForAircraft(designator, null) is null ? AnpAircraft.ForLight(icaoClass, designator) : null);

    // ─── Private ──────────────────────────────────────────────────────────────

    private void Load(ResourcePathResolver resolver)
    {
        // File is copied to <AppBaseDir>/resources/noise_raw.csv by the .csproj.
        var path = resolver.NoiseRawCsv;
        if (!File.Exists(path))
        {
            _log.LogWarning("[NoiseData] noise_raw.csv not found at {Path}.", path);
            return;
        }

        // Keyed by normalised type during accumulation
        var accumulator = new Dictionary<string, AccEntry>(StringComparer.OrdinalIgnoreCase);

        var lineNum = 0;
        foreach (var line in File.ReadLines(path))
        {
            lineNum++;
            if (lineNum == 1) continue;  // skip header
            if (string.IsNullOrWhiteSpace(line)) continue;

            // CSV columns: icao_type, manufacturer, model, mtow_t,
            //              epndb_takeoff, epndb_sideline, epndb_approach, cert_source
            // Manufacturer names can hold a comma inside quotes.
            var cols = Regex.Split(line, ",(?=(?:[^\"]*\"[^\"]*\")*[^\"]*$)").Select(c => c.Trim('"')).ToArray();
            if (cols.Length < 8) continue;

            var icaoType   = cols[0].Trim();
            var mfr        = cols[1].Trim();
            var model      = cols[2].Trim();
            var normKey    = Normalise(icaoType);

            if (!double.TryParse(cols[3], System.Globalization.NumberStyles.Float,
                    System.Globalization.CultureInfo.InvariantCulture, out var mtow))
                continue;
            if (!double.TryParse(cols[4], System.Globalization.NumberStyles.Float,
                    System.Globalization.CultureInfo.InvariantCulture, out var takeoff))
                continue;
            if (!double.TryParse(cols[5], System.Globalization.NumberStyles.Float,
                    System.Globalization.CultureInfo.InvariantCulture, out var sideline))
                continue;
            if (!double.TryParse(cols[6], System.Globalization.NumberStyles.Float,
                    System.Globalization.CultureInfo.InvariantCulture, out var approach))
                continue;

            var certSource = cols[7].Trim();

            if (!accumulator.TryGetValue(normKey, out var acc))
            {
                acc = new AccEntry(icaoType, mfr, model, certSource);
                accumulator[normKey] = acc;
            }

            acc.TakeoffSum  += Energy(takeoff);
            acc.SidelineSum += Energy(sideline);
            acc.ApproachSum += Energy(approach);
            acc.MtowMax      = Math.Max(acc.MtowMax, mtow);
            acc.Count++;
        }

        foreach (var (normKey, acc) in accumulator)
            _byNormKey[normKey] = Average(acc.OriginalType, [acc]);

        var byName = accumulator.Values.ToDictionary(a => a.OriginalType);
        foreach (var designator in CertifiedTypes.Designators)
        {
            var family = CertifiedTypes.Matching(designator, byName.Keys).Select(n => byName[n]).ToList();
            if (family.Count > 0) _byDesignator[designator] = Average(designator, family);
        }

        foreach (var (missing, substitute) in AnpAircraft.Substitutes)
            if (_byDesignator.TryGetValue(missing, out var levels) && _byDesignator.TryGetValue(substitute, out var own)
                && AnpAircraft.Find(substitute) is { } tables)
                _substitutes[missing] = tables.StandingFor(ToReference(levels), ToReference(own));

        _log.LogInformation("[NoiseData] Loaded {Count} distinct aircraft types from noise_raw.csv.", _byNormKey.Count);
    }

    private static double Energy(double level) => Math.Pow(10.0, level / 10.0);
    private static double Level(double energy) => 10.0 * Math.Log10(energy);

    /// <summary>
    /// Energy mean over all certificates, so a variant with more of them weighs more.
    /// The mass and the engine of the aircraft overhead are unknown: no single variant can be chosen.
    /// </summary>
    private static AggregatedEntry Average(string name, IReadOnlyList<AccEntry> variants)
    {
        var count = variants.Sum(v => v.Count);
        return new AggregatedEntry(
            OriginalType: name,
            Manufacturer: variants[0].Manufacturer,
            Model:        variants[0].Model,
            AvgTakeoff:   Level(variants.Sum(v => v.TakeoffSum)  / count),
            AvgSideline:  Level(variants.Sum(v => v.SidelineSum) / count),
            AvgApproach:  Level(variants.Sum(v => v.ApproachSum) / count),
            MaxMtow:      variants.Max(v => v.MtowMax),
            Count:        count,
            CertSource:   variants[0].CertSource);
    }

    private static AircraftNoiseReference ToReference(AggregatedEntry e) => new()
    {
        AircraftType   = e.OriginalType,
        TakeOff_EPNdB  = e.AvgTakeoff,
        Sideline_EPNdB = e.AvgSideline,
        Approach_EPNdB = e.AvgApproach,
        MaxMtow_Tons   = e.MaxMtow,
    };

    private static NoiseDataResponse ToResponse(AggregatedEntry e) =>
        new(
            MatchedType:       e.OriginalType,
            Manufacturer:      e.Manufacturer,
            Model:             e.Model,
            IsExactMatch:      true,
            MatchScore:        0,
            AvgTakeoffEpndb:   Math.Round(e.AvgTakeoff,  1),
            AvgSidelineEpndb:  Math.Round(e.AvgSideline, 1),
            AvgApproachEpndb:  Math.Round(e.AvgApproach, 1),
            MaxMtowTonnes:     e.MaxMtow,
            SampleCount:       e.Count,
            CertSource:        e.CertSource
        );

    /// <summary>
    /// Strips spaces, dashes, dots and lower-cases so that
    /// "737-800", "737 800", "737.800" all normalise to "737800".
    /// </summary>
    private static string Normalise(string s) =>
        s.ToLowerInvariant()
         .Replace(" ", "")
         .Replace("-", "")
         .Replace(".", "")
         .Replace("_", "");

    // ─── Inner types ──────────────────────────────────────────────────────────

    private sealed class AccEntry(string originalType, string manufacturer, string model, string certSource)
    {
        public string OriginalType { get; } = originalType;
        public string Manufacturer { get; } = manufacturer;
        public string Model        { get; } = model;
        public string CertSource   { get; } = certSource;
        // Sums of energies, not of decibels.
        public double TakeoffSum;
        public double SidelineSum;
        public double ApproachSum;
        public double MtowMax;
        public int    Count;
    }

    private sealed record AggregatedEntry(
        string OriginalType,
        string Manufacturer,
        string Model,
        double AvgTakeoff,
        double AvgSideline,
        double AvgApproach,
        double MaxMtow,
        int    Count,
        string CertSource
    );
}


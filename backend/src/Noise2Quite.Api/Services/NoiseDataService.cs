using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Loads noise_raw.csv once at startup and provides fast lookup by aircraft type.
///
/// Lookup strategy
/// ───────────────
///   1. Exact match (case-insensitive) on icao_type column.
///   2. If no exact match → normalise both strings (strip spaces, dashes, dots,
///      lower-case) and try again.
///   3. If still no match → compute Levenshtein distance between the query
///      and every distinct type key, return the closest one.
///
/// Multiple rows per type (different MTOW variants) are averaged together so the
/// caller receives a single representative record.
/// </summary>
public sealed class NoiseDataService
{
    // Aggregated records keyed by normalised type string for O(1) lookup.
    private readonly Dictionary<string, AggregatedEntry> _byNormKey  = new(StringComparer.OrdinalIgnoreCase);
    // Original (display) type → normalised key reverse map.
    private readonly Dictionary<string, string>          _origToNorm = new(StringComparer.OrdinalIgnoreCase);

    private readonly ILogger<NoiseDataService> _log;

    public NoiseDataService(ILogger<NoiseDataService> log, IWebHostEnvironment env)
    {
        _log = log;
        Load(env);
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Look up noise data for <paramref name="aircraftType"/>.
    /// Returns the best matching record, or <c>null</c> when the database is empty.
    /// </summary>
    public NoiseDataResponse? Lookup(string aircraftType)
    {
        if (_byNormKey.Count == 0) return null;

        var normQuery = Normalise(aircraftType);

        // ── 1. Exact normalised match ─────────────────────────────────────────
        if (_byNormKey.TryGetValue(normQuery, out var exact))
            return ToResponse(exact, matchScore: 0, isExact: true);

        // ── 2. Fuzzy: find the nearest type by Levenshtein distance ───────────
        var best      = default(AggregatedEntry);
        var bestScore = int.MaxValue;

        foreach (var (normKey, entry) in _byNormKey)
        {
            var dist = Levenshtein(normQuery, normKey);
            if (dist < bestScore)
            {
                bestScore = dist;
                best      = entry;
                if (dist == 0) break;   // can't do better
            }
        }

        if (best is null) return null;

        _log.LogDebug(
            "[NoiseData] Fuzzy match: '{Query}' → '{Matched}' (distance={Score})",
            aircraftType, best.OriginalType, bestScore);

        return ToResponse(best, matchScore: bestScore, isExact: false);
    }

    // ─── Private ──────────────────────────────────────────────────────────────

    private void Load(IWebHostEnvironment env)
    {
        // File is copied to <ContentRoot>/Resources/noise_raw.csv by the .csproj.
        var path = Path.Combine(env.ContentRootPath, "Resources", "noise_raw.csv");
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
            var cols = line.Split(',');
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

            acc.TakeoffSum  += takeoff;
            acc.SidelineSum += sideline;
            acc.ApproachSum += approach;
            acc.MtowMax      = Math.Max(acc.MtowMax, mtow);
            acc.Count++;
        }

        foreach (var (normKey, acc) in accumulator)
        {
            _byNormKey[normKey] = new AggregatedEntry(
                OriginalType:     acc.OriginalType,
                Manufacturer:     acc.Manufacturer,
                Model:            acc.Model,
                AvgTakeoff:       acc.TakeoffSum  / acc.Count,
                AvgSideline:      acc.SidelineSum / acc.Count,
                AvgApproach:      acc.ApproachSum / acc.Count,
                MaxMtow:          acc.MtowMax,
                Count:            acc.Count,
                CertSource:       acc.CertSource
            );
            _origToNorm[acc.OriginalType] = normKey;
        }

        _log.LogInformation("[NoiseData] Loaded {Count} distinct aircraft types from noise_raw.csv.", _byNormKey.Count);
    }

    private static NoiseDataResponse ToResponse(AggregatedEntry e, int matchScore, bool isExact) =>
        new(
            MatchedType:       e.OriginalType,
            Manufacturer:      e.Manufacturer,
            Model:             e.Model,
            IsExactMatch:      isExact,
            MatchScore:        matchScore,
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

    /// <summary>Standard iterative Levenshtein distance (O(m*n) time, O(n) space).</summary>
    private static int Levenshtein(string a, string b)
    {
        if (a.Length == 0) return b.Length;
        if (b.Length == 0) return a.Length;

        var prev = new int[b.Length + 1];
        var curr = new int[b.Length + 1];

        for (var j = 0; j <= b.Length; j++) prev[j] = j;

        for (var i = 1; i <= a.Length; i++)
        {
            curr[0] = i;
            for (var j = 1; j <= b.Length; j++)
            {
                var cost = a[i - 1] == b[j - 1] ? 0 : 1;
                curr[j] = Math.Min(
                    Math.Min(curr[j - 1] + 1, prev[j] + 1),
                    prev[j - 1] + cost);
            }
            Array.Copy(curr, prev, b.Length + 1);
        }

        return prev[b.Length];
    }

    // ─── Inner types ──────────────────────────────────────────────────────────

    private sealed class AccEntry(string originalType, string manufacturer, string model, string certSource)
    {
        public string OriginalType { get; } = originalType;
        public string Manufacturer { get; } = manufacturer;
        public string Model        { get; } = model;
        public string CertSource   { get; } = certSource;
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


using System.Collections.Concurrent;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Loads aircraft metadata from the OpenSky full aircraft-database CSV.
/// Replaces the per-request OpenSkyMetadataService with a zero-latency local lookup.
///
/// CSV layout (no header row, single-quoted values):
///   col  0 : icao24
///   col  6 : country
///   col 12 : manufacturerCode
///   col 13 : manufacturerName
///   col 14 : model
///   col 18 : operatorName
///   col 21 : operatorIcao
///   col 26 : registration
///   col 30 : typecode
///
/// Watching: a FileSystemWatcher reloads the dictionary whenever the CSV file
/// is replaced (debounced 500 ms to avoid double-fire on Windows).
/// </summary>
public sealed class AircraftCsvMetadataService : IDisposable
{
    private readonly ILogger<AircraftCsvMetadataService> _log;
    private readonly string _csvPath;

    // Swapped atomically on reload
    private volatile Dictionary<string, CsvAircraftRecord> _db = new(StringComparer.OrdinalIgnoreCase);

    private readonly FileSystemWatcher _watcher;
    private readonly SemaphoreSlim     _reloadLock = new(1, 1);
    private          Timer?            _debounceTimer;

    public AircraftCsvMetadataService(
        IWebHostEnvironment                      env,
        ILogger<AircraftCsvMetadataService>      log)
    {
        _log = log;

        _csvPath = Path.Combine(
            env.ContentRootPath,
            "Resources", "OpenSkyAircraftCompleteDb",
            "aircraft-database-complete-2025-08.csv");

        if (!File.Exists(_csvPath))
        {
            _log.LogWarning("[CsvMeta] CSV not found at {Path}. Metadata lookups will return null.", _csvPath);
        }
        else
        {
            _db = LoadCsv(_csvPath, _log);
            _log.LogInformation("[CsvMeta] Loaded {Count:N0} records from CSV.", _db.Count);
        }

        // Watch for file replacement (rare but supported)
        var dir  = Path.GetDirectoryName(_csvPath)!;
        var file = Path.GetFileName(_csvPath);
        _watcher = new FileSystemWatcher(dir, file)
        {
            NotifyFilter           = NotifyFilters.LastWrite | NotifyFilters.FileName,
            EnableRaisingEvents    = true,
            IncludeSubdirectories  = false,
        };
        _watcher.Changed += OnFileChanged;
        _watcher.Created += OnFileChanged;
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>O(1) lookup. Returns null when icao24 is not in the database.</summary>
    public CsvAircraftRecord? Lookup(string? icao24)
    {
        if (string.IsNullOrWhiteSpace(icao24)) return null;
        _db.TryGetValue(icao24.Trim(), out var r);
        return r;
    }

    // ─── Hot-reload ───────────────────────────────────────────────────────────

    private void OnFileChanged(object sender, FileSystemEventArgs e)
    {
        // Debounce: reset the 500 ms timer on every event
        _debounceTimer?.Dispose();
        _debounceTimer = new Timer(_ => _ = ReloadAsync(), null,
            TimeSpan.FromMilliseconds(500), Timeout.InfiniteTimeSpan);
    }

    private async Task ReloadAsync()
    {
        if (!await _reloadLock.WaitAsync(0)) return; // already reloading
        try
        {
            _log.LogInformation("[CsvMeta] File changed – reloading CSV.");
            var newDb = LoadCsv(_csvPath, _log);
            _db = newDb;   // atomic reference swap (volatile)
            _log.LogInformation("[CsvMeta] Reload complete – {Count:N0} records.", newDb.Count);
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[CsvMeta] Reload failed.");
        }
        finally
        {
            _reloadLock.Release();
        }
    }

    // ─── CSV loader ───────────────────────────────────────────────────────────

    private static Dictionary<string, CsvAircraftRecord> LoadCsv(
        string path, ILogger log)
    {
        var db    = new Dictionary<string, CsvAircraftRecord>(600_000, StringComparer.OrdinalIgnoreCase);
        var lines = 0;
        var skipped = 0;

        foreach (var rawLine in File.ReadLines(path))
        {
            lines++;
            // Simple split – values may be single-quoted; strip quotes and trim
            var parts = rawLine.Split(',');
            if (parts.Length < 31) { skipped++; continue; }

            var icao24 = Strip(parts[0]);
            if (string.IsNullOrWhiteSpace(icao24)) { skipped++; continue; }

            var record = new CsvAircraftRecord(
                Icao24:           icao24,
                Registration:     Strip(parts[26]),
                ManufacturerCode: Strip(parts[12]),
                ManufacturerName: Strip(parts[13]),
                Model:            Strip(parts[14]),
                Typecode:         Strip(parts[30]),
                OperatorIcao:     Strip(parts[21]),
                OperatorName:     Strip(parts[18]),
                Country:          Strip(parts[6])
            );

            db[icao24] = record;
        }

        log.LogDebug("[CsvMeta] Parsed {Lines} lines – {Loaded} loaded, {Skipped} skipped.",
            lines, db.Count, skipped);
        return db;
    }

    /// <summary>Removes surrounding single-quotes and whitespace; returns null for empty / placeholder values.</summary>
    private static string? Strip(string s)
    {
        var v = s.Trim().Trim('\'').Trim();
        return v.Length == 0 || v == "unknown" || v == "unknow" ? null : v;
    }

    public void Dispose()
    {
        _watcher.Dispose();
        _debounceTimer?.Dispose();
        _reloadLock.Dispose();
    }
}


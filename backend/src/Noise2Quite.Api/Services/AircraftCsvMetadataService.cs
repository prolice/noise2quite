using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Loads aircraft metadata from the OpenSky full aircraft-database CSV,
/// which is stored as a set of ≤20 MB split parts:
///
///   Resources/OpenSkyAircraftCompleteDb/part_001.csv
///   Resources/OpenSkyAircraftCompleteDb/part_002.csv
///   …
///
/// Why split files?
///   The full database (≈ 103 MB) exceeds GitHub's 100 MB hard limit per file.
///   Splitting into ≤20 MB parts keeps every file well within the limit while
///   the runtime loads them all in sequence and merges into one in-memory dictionary.
///
/// Lifecycle:
///   • Constructor: loads all existing parts synchronously (fast startup for small parts).
///   • FileSystemWatcher: reloads whenever any part file is created / changed / deleted
///     (debounced 500 ms to absorb multi-file write bursts during a version swap).
///   • <see cref="ReplaceWithNewCsvAsync"/>: accepts a stream of a freshly downloaded
///     full CSV, splits it into ≤<see cref="MaxPartBytes"/> byte parts, atomically
///     replaces the old set of parts, and triggers a reload.  The original full CSV
///     is never persisted to disk.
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
/// </summary>
public sealed class AircraftCsvMetadataService : IDisposable
{
    // ── Configuration ─────────────────────────────────────────────────────────

    /// <summary>Maximum part size in bytes (20 MB).</summary>
    public const long MaxPartBytes = 20L * 1024 * 1024;

    /// <summary>Prefix used to identify part files in the directory.</summary>
    public const string PartPrefix = "part_";

    /// <summary>Extension of the split part files.</summary>
    public const string PartExt = ".csv";

    // ── State ─────────────────────────────────────────────────────────────────

    private readonly ILogger<AircraftCsvMetadataService> _log;
    private readonly string _dbDir;

    /// <summary>Swapped atomically on every reload.</summary>
    private volatile Dictionary<string, CsvAircraftRecord> _db =
        new(StringComparer.OrdinalIgnoreCase);

    private readonly FileSystemWatcher _watcher;
    private readonly SemaphoreSlim     _reloadLock = new(1, 1);
    private          Timer?            _debounceTimer;

    // ── Constructor ───────────────────────────────────────────────────────────

    public AircraftCsvMetadataService(
        ResourcePathResolver                     resolver,
        ILogger<AircraftCsvMetadataService>      log)
    {
        _log = log;

        _dbDir = resolver.OpenSkyAircraftDbDir;

        Directory.CreateDirectory(_dbDir); // ensure directory exists

        var parts = GetPartFiles(_dbDir);
        if (parts.Length == 0)
        {
            _log.LogWarning(
                "[CsvMeta] No part files (part_NNN.csv) found in {Dir}. " +
                "Metadata lookups will return null until a database is uploaded.",
                _dbDir);
        }
        else
        {
            _db = LoadParts(parts, _log);
            _log.LogInformation(
                "[CsvMeta] Loaded {Count:N0} records from {Parts} part file(s) in {Dir}.",
                _db.Count, parts.Length, _dbDir);
        }

        // Watch for any part-file creation / change / deletion in the directory
        _watcher = new FileSystemWatcher(_dbDir, $"{PartPrefix}*{PartExt}")
        {
            NotifyFilter          = NotifyFilters.LastWrite | NotifyFilters.FileName,
            EnableRaisingEvents   = true,
            IncludeSubdirectories = false,
        };
        _watcher.Changed += OnDirectoryChanged;
        _watcher.Created += OnDirectoryChanged;
        _watcher.Deleted += OnDirectoryChanged;
        _watcher.Renamed += OnDirectoryChanged;
    }

    // ── Public API ────────────────────────────────────────────────────────────

    /// <summary>O(1) lookup. Returns null when the icao24 is not in the database.</summary>
    public CsvAircraftRecord? Lookup(string? icao24)
    {
        if (string.IsNullOrWhiteSpace(icao24)) return null;
        _db.TryGetValue(icao24.Trim(), out var r);
        return r;
    }

    /// <summary>Number of records currently loaded.</summary>
    public int RecordCount => _db.Count;

    /// <summary>
    /// Returns the sorted list of part file names currently on disk.
    /// Useful for diagnostics / the admin endpoint.
    /// </summary>
    public IReadOnlyList<string> PartFileNames =>
        GetPartFiles(_dbDir).Select(Path.GetFileName).OfType<string>().ToList();

    /// <summary>
    /// Accepts a stream of a freshly downloaded full OpenSky aircraft-database CSV,
    /// splits it into ≤<see cref="MaxPartBytes"/> byte parts, atomically replaces
    /// the old set of parts on disk, and reloads the in-memory dictionary.
    ///
    /// The original unsplit CSV stream is never persisted — only the parts are written.
    ///
    /// Strategy:
    ///   1. Stream lines from <paramref name="fullCsvStream"/> into a set of temp files
    ///      (part_001.csv.tmp, part_002.csv.tmp, …) in the same directory.
    ///   2. Reload from the temp files to validate they parse correctly.
    ///   3. Delete all existing part_NNN.csv files.
    ///   4. Rename each .tmp file to its final name.
    ///   5. Atomically swap the in-memory dictionary.
    /// </summary>
    /// <param name="fullCsvStream">Readable stream of the new full CSV (not disposed by this method).</param>
    /// <param name="ct">Cancellation token.</param>
    /// <returns>Number of records loaded from the new database.</returns>
    public async Task<int> ReplaceWithNewCsvAsync(Stream fullCsvStream, CancellationToken ct = default)
    {
        if (!await _reloadLock.WaitAsync(TimeSpan.FromMinutes(5), ct))
            throw new InvalidOperationException("Another database replacement is already in progress.");

        try
        {
            _log.LogInformation("[CsvMeta] Starting database replacement from new CSV stream.");

            // ── Step 1: split into temp files ─────────────────────────────────
            var tmpFiles = await SplitStreamToTempFilesAsync(fullCsvStream, _dbDir, ct);
            _log.LogInformation("[CsvMeta] Written {N} temp part file(s).", tmpFiles.Count);

            // ── Step 2: validate by loading temp files ────────────────────────
            var newDb = LoadParts(tmpFiles.ToArray(), _log);
            _log.LogInformation("[CsvMeta] Validated {Count:N0} records from new parts.", newDb.Count);

            // ── Step 3: delete old parts ──────────────────────────────────────
            foreach (var old in GetPartFiles(_dbDir))
            {
                try   { File.Delete(old); }
                catch (Exception ex)
                { _log.LogWarning(ex, "[CsvMeta] Could not delete old part {F}.", old); }
            }

            // ── Step 4: rename .tmp → .csv ────────────────────────────────────
            foreach (var tmp in tmpFiles)
            {
                var final = tmp[..^4]; // strip ".tmp"
                File.Move(tmp, final, overwrite: true);
            }

            // ── Step 5: atomic swap ───────────────────────────────────────────
            _db = newDb;

            _log.LogInformation(
                "[CsvMeta] Database replacement complete. {Count:N0} records, {Parts} part(s).",
                newDb.Count, tmpFiles.Count);

            return newDb.Count;
        }
        catch
        {
            // Clean up any leftover temp files on failure
            foreach (var tmp in Directory.GetFiles(_dbDir, "*.tmp"))
            {
                try { File.Delete(tmp); } catch { /* best-effort */ }
            }
            throw;
        }
        finally
        {
            _reloadLock.Release();
        }
    }

    // ── Hot-reload (FileSystemWatcher) ────────────────────────────────────────

    private void OnDirectoryChanged(object sender, FileSystemEventArgs e)
    {
        // Debounce: absorb burst writes during a multi-part version swap
        _debounceTimer?.Dispose();
        _debounceTimer = new Timer(
            _ => _ = ReloadFromDiskAsync(),
            null,
            TimeSpan.FromMilliseconds(500),
            Timeout.InfiniteTimeSpan);
    }

    private async Task ReloadFromDiskAsync()
    {
        if (!await _reloadLock.WaitAsync(0)) return; // already reloading
        try
        {
            var parts = GetPartFiles(_dbDir);
            if (parts.Length == 0)
            {
                _log.LogWarning("[CsvMeta] Hot-reload: no part files found.");
                return;
            }
            _log.LogInformation("[CsvMeta] Hot-reload triggered – reloading {N} part(s).", parts.Length);
            var newDb = LoadParts(parts, _log);
            _db = newDb;
            _log.LogInformation("[CsvMeta] Hot-reload complete – {Count:N0} records.", newDb.Count);
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[CsvMeta] Hot-reload failed.");
        }
        finally
        {
            _reloadLock.Release();
        }
    }

    // ── Static helpers ────────────────────────────────────────────────────────

    /// <summary>Returns sorted part file paths (part_001.csv, part_002.csv, …).</summary>
    private static string[] GetPartFiles(string dir) =>
        Directory.GetFiles(dir, $"{PartPrefix}*{PartExt}")
                 .OrderBy(p => p, StringComparer.OrdinalIgnoreCase)
                 .ToArray();

    /// <summary>
    /// Reads all part files in order and merges them into one dictionary.
    /// Later parts overwrite earlier ones on duplicate icao24 (consistent with
    /// a single-file load where the last occurrence wins).
    /// </summary>
    private static Dictionary<string, CsvAircraftRecord> LoadParts(
        string[] partFiles, ILogger log)
    {
        var db      = new Dictionary<string, CsvAircraftRecord>(700_000, StringComparer.OrdinalIgnoreCase);
        var total   = 0;
        var skipped = 0;

        foreach (var path in partFiles)
        {
            foreach (var rawLine in File.ReadLines(path))
            {
                total++;
                var parts = SplitLine(rawLine);
                if (parts.Count != ColumnCount || Strip(parts[0]) is not { Length: 6 } icao24
                    || !icao24.All(char.IsAsciiHexDigit)) { skipped++; continue; }
                var operatorIcao = Strip(parts[21]);

                db[icao24] = new CsvAircraftRecord(
                    Icao24:           icao24,
                    Registration:     Strip(parts[26]),
                    ManufacturerCode: Strip(parts[12]),
                    ManufacturerName: Strip(parts[13]),
                    Model:            Strip(parts[14]),
                    Typecode:         Strip(parts[30]),
                    OperatorIcao:     operatorIcao,
                    // Often empty. With an airline code the owner is the airline; without one it may be a person.
                    OperatorName:     Strip(parts[18]) ?? (operatorIcao is null ? null : Strip(parts[22])),
                    Country:          Strip(parts[6]),
                    AircraftClass:    Strip(parts[10])
                );
            }
        }

        CompleteClasses(db);

        log.LogDebug("[CsvMeta] Parsed {Lines} lines across {Files} file(s) – {Loaded} loaded, {Skipped} skipped.",
            total, partFiles.Length, db.Count, skipped);
        return db;
    }

    /// <summary>
    /// Gives records without an ICAO class the class of the other aircraft with the same typecode.
    /// </summary>
    public static void CompleteClasses(Dictionary<string, CsvAircraftRecord> db)
    {
        var classes = db.Values
            .Where(r => r is { Typecode: not null, AircraftClass.Length: 3 })
            .GroupBy(r => r.Typecode!, r => r.AircraftClass!)
            .ToDictionary(g => g.Key, g => g.CountBy(c => c).MaxBy(c => c.Value).Key);

        foreach (var r in db.Values.Where(r => r.AircraftClass is null && r.Typecode is not null).ToList())
            if (classes.TryGetValue(r.Typecode!, out var known))
                db[r.Icao24] = r with { AircraftClass = known };
    }

    /// <summary>
    /// Reads <paramref name="fullCsvStream"/> line-by-line and writes successive
    /// ≤<see cref="MaxPartBytes"/>-byte temp files into <paramref name="dir"/>.
    ///
    /// Uses a byte-budget approach: starts a new part when the accumulated
    /// UTF-8 byte count of lines written so far would exceed <see cref="MaxPartBytes"/>.
    ///
    /// Temp file names: part_001.csv.tmp, part_002.csv.tmp, …
    /// </summary>
    private static async Task<List<string>> SplitStreamToTempFilesAsync(
        Stream fullCsvStream, string dir, CancellationToken ct)
    {
        var tmpFiles  = new List<string>();
        var partIndex = 1;
        StreamWriter? writer   = null;
        long          partSize = 0;

        try
        {
            using var reader = new StreamReader(fullCsvStream, leaveOpen: true);

            while (true)
            {
                ct.ThrowIfCancellationRequested();
                var line = await reader.ReadLineAsync(ct);
                if (line is null) break;

                var lineBytes = System.Text.Encoding.UTF8.GetByteCount(line) + 1; // +1 for newline

                // Open a new part if this is the first line or the part is full
                if (writer is null || partSize + lineBytes > MaxPartBytes)
                {
                    if (writer is not null)
                    {
                        await writer.FlushAsync(ct);
                        writer.Dispose();
                        writer = null;
                    }

                    var tmpPath = Path.Combine(dir, $"{PartPrefix}{partIndex:D3}{PartExt}.tmp");
                    tmpFiles.Add(tmpPath);
                    writer    = new StreamWriter(tmpPath, append: false,
                        encoding: System.Text.Encoding.UTF8);
                    partSize  = 0;
                    partIndex++;
                }

                await writer.WriteLineAsync(line.AsMemory(), ct);
                partSize += lineBytes;
            }
        }
        finally
        {
            if (writer is not null)
            {
                await writer.FlushAsync(ct);
                writer.Dispose();
            }
        }

        return tmpFiles;
    }

    /// <summary>Removes surrounding single-quotes and whitespace; returns null for empty / placeholder values.</summary>
    private const int ColumnCount = 32;

    /// <summary>
    /// Fields of a line. Quoted ones may contain commas and lone quotes: a quote only closes
    /// a field when a comma or the end of the line follows.
    /// </summary>
    public static List<string> SplitLine(string line)
    {
        var fields = new List<string>(ColumnCount);
        for (var start = 0; start <= line.Length;)
        {
            var quoted = start < line.Length && line[start] == '\'';
            var end    = line.IndexOf(quoted ? "'," : ",", quoted ? start + 1 : start, StringComparison.Ordinal);
            if (end < 0) end = line.Length; else if (quoted) end++;
            fields.Add(line[start..end]);
            start = end + 1;
        }
        return fields;
    }

    private static string? Strip(string s)
    {
        var v = s.Trim().Trim('\'').Trim();
        return v.Length == 0 || v == "unknown" || v == "unknow" ? null : v;
    }

    // ── IDisposable ───────────────────────────────────────────────────────────

    public void Dispose()
    {
        _watcher.Dispose();
        _debounceTimer?.Dispose();
        _reloadLock.Dispose();
    }
}


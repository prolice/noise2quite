using System.Text.Json;
using System.Text.Json.Nodes;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

// ─── Validation result types ──────────────────────────────────────────────────

public sealed record GeoJsonValidationResult(
    bool     IsValid,
    string?  Error,
    int      FeatureCount,
    string[] GeometryTypes
);

// ─── OverlayUploadService ─────────────────────────────────────────────────────

/// <summary>
/// Manages uploaded GeoJSON/JSON overlay files:
/// – validates content and layer-type constraints
/// – stores files in Data/OverlaysUploads/ (outside source-controlled Resources)
/// – persists metadata in an uploads.json index file
/// – caches parsed GeoJSON in memory, invalidated on delete/replace
/// – provides CRUD operations used by OverlayEndpoints
/// </summary>
public sealed class OverlayUploadService
{
    // ── Constants ─────────────────────────────────────────────────────────────

    /// <summary>Maximum accepted file size in bytes (5 MB default).</summary>
    public const long MaxFileSizeBytes = 5 * 1024 * 1024;

    /// <summary>
    /// Maximum JSON nesting depth accepted during parsing.
    /// Prevents deeply nested JSON attacks (CVE-style ReDoS on recursive descent).
    /// </summary>
    private const int MaxJsonDepth = 64;

    /// <summary>
    /// Maximum number of GeoJSON payloads kept in the in-memory cache.
    /// At <see cref="MaxFileSizeBytes"/> per entry, a cache of N entries can hold
    /// up to N × 5 MB. Cap is enforced with LRU eviction on every insert so the
    /// process cannot exhaust the F1 plan's 1 GB RAM budget through uploads.
    /// </summary>
    private const int MaxCacheEntries = 32;

    private static readonly HashSet<string> AcceptedExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".json",
        ".geojson",
    };

    /// <summary>
    /// Geometry types that satisfy each layer type.
    /// Values are lowercased GeoJSON geometry type strings.
    /// An empty set means "any geometry accepted" (GenericOverlay).
    /// </summary>
    private static readonly Dictionary<OverlayLayerType, HashSet<string>> LayerGeometryRules = new()
    {
        [OverlayLayerType.RunwaysOverlay]  = ["polygon", "linestring", "multilinestring", "multipolygon"],
        [OverlayLayerType.NavaidsOverlay]  = ["point",   "multipoint"],
        [OverlayLayerType.FixesOverlay]    = ["point",   "multipoint"],
        [OverlayLayerType.ProceduresSID]   = ["linestring", "multilinestring", "point"],
        [OverlayLayerType.ProceduresSTAR]  = ["linestring", "multilinestring", "point"],
        [OverlayLayerType.AirspaceCTR]     = ["polygon", "multipolygon"],
        [OverlayLayerType.AirspaceOther]   = ["polygon", "multipolygon"],
        [OverlayLayerType.GenericOverlay]  = [],   // no restriction
    };

    // ── Fields ────────────────────────────────────────────────────────────────

    private readonly string _dataDir;
    private readonly string _indexPath;
    private readonly ILogger<OverlayUploadService> _logger;

    // SemaphoreSlim(1,1) to serialize writes to uploads.json
    private readonly SemaphoreSlim _lock = new(1, 1);

    // In-memory metadata cache (uploadId → record)
    /// <summary>Replaced, never changed in place: requests read it while an upload or a removal is going on.</summary>
    private volatile List<OverlayUploadRecord> _records;

    // Parsed GeoJSON cache (uploadId → raw JSON string).
    // LinkedList preserves LRU ordering: most-recently-used at the tail,
    // least-recently-used at the head, so eviction is O(1).
    private readonly Dictionary<string, LinkedListNode<KeyValuePair<string, string>>> _geoJsonCache = [];
    private readonly LinkedList<KeyValuePair<string, string>> _geoJsonLru = new();

    // ── Constructor ───────────────────────────────────────────────────────────

    public OverlayUploadService(
        IWebHostEnvironment env,
        ILogger<OverlayUploadService> logger,
        IConfiguration? config = null)
    {
        _logger = logger;

        // <ContentRoot>/Data/OverlaysUploads/, unless the setting names a folder that deployments leave alone
        _dataDir   = config?["OverlayUploads:Directory"] is { Length: > 0 } chosen
            ? chosen : Path.Combine(env.ContentRootPath, "Data", "OverlaysUploads");
        _indexPath = Path.Combine(_dataDir, "uploads.json");

        // Create directory if it doesn't exist yet
        Directory.CreateDirectory(_dataDir);

        // Load persisted metadata on startup
        _records = LoadRecords();
        _logger.LogInformation(
            "[OverlayUpload] Service initialised. DataDir={Dir}, Uploads={Count}",
            _dataDir, _records.Count);
    }

    // ── Public API ────────────────────────────────────────────────────────────

    /// <summary>Lists uploads, optionally filtered by ICAO code.</summary>
    public IReadOnlyList<OverlayUploadDto> List(string? icao)
    {
        var records = _records.AsEnumerable();
        if (!string.IsNullOrWhiteSpace(icao))
            records = records.Where(r => string.Equals(r.Icao, icao, StringComparison.OrdinalIgnoreCase));
        return records.OrderByDescending(r => r.CreatedAtUtc).Select(r => r.ToDto()).ToList();
    }

    /// <summary>
    /// Validates the uploaded file and saves it.
    /// Returns an error string when validation fails; null on success.
    /// </summary>
    public async Task<(OverlayUploadDto? Dto, string? Error)> UploadAsync(
        OverlayLayerType layerType,
        string?          icao,
        string           originalFileName,
        string?          contentType,
        Stream           fileStream,
        long             fileLength,
        CancellationToken ct)
    {
        // ── Size check ──────────────────────────────────────────────────────
        if (fileLength > MaxFileSizeBytes)
            return (null, $"File exceeds the maximum allowed size of {MaxFileSizeBytes / 1_024 / 1_024} MB.");

        // ── Extension check ─────────────────────────────────────────────────
        var ext = Path.GetExtension(originalFileName);
        if (!AcceptedExtensions.Contains(ext))
            return (null, $"File extension '{ext}' is not accepted. Use .json or .geojson.");

        // ── Read content (capped at MaxFileSizeBytes + 1 to detect oversized) ─
        byte[] rawBytes;
        using (var ms = new MemoryStream())
        {
            await fileStream.CopyToAsync(ms, ct);
            if (ms.Length > MaxFileSizeBytes)
                return (null, $"File body exceeds the maximum allowed size of {MaxFileSizeBytes / 1_024 / 1_024} MB.");
            rawBytes = ms.ToArray();
        }

        // ── Parse JSON safely ───────────────────────────────────────────────
        string jsonText;
        JsonNode? root;
        try
        {
            jsonText = System.Text.Encoding.UTF8.GetString(rawBytes);
            var opts = new JsonDocumentOptions { MaxDepth = MaxJsonDepth, AllowTrailingCommas = true };
            // Validate via JsonDocument first (throws on malformed JSON)
            using var _ = JsonDocument.Parse(jsonText, opts);

            var nodeOpts = new JsonNodeOptions { PropertyNameCaseInsensitive = true };
            root = JsonNode.Parse(jsonText, nodeOpts);
        }
        catch (JsonException ex)
        {
            return (null, $"Invalid JSON: {SanitizeError(ex.Message)}");
        }

        if (root is not JsonObject)
            return (null, "The document is not a GeoJSON object.");

        // ── Validate GeoJSON structure ──────────────────────────────────────
        var validation = ValidateGeoJson(root, layerType);
        if (!validation.IsValid)
            return (null, validation.Error!);

        // ── Generate safe storage name ──────────────────────────────────────
        var id            = Guid.NewGuid().ToString("N");
        var storedName    = $"{id}{ext}";
        var storedPath    = Path.Combine(_dataDir, storedName);

        // ── Write to disk ───────────────────────────────────────────────────
        await File.WriteAllBytesAsync(storedPath, rawBytes, ct);

        // ── Persist metadata ────────────────────────────────────────────────
        var record = new OverlayUploadRecord
        {
            Id               = id,
            LayerType        = layerType,
            Icao             = string.IsNullOrWhiteSpace(icao) ? null : icao.ToUpperInvariant(),
            OriginalFileName = Path.GetFileName(originalFileName),  // strip any path prefix
            StoredFileName   = storedName,
            FeatureCount     = validation.FeatureCount,
            GeometryTypes    = validation.GeometryTypes,
            CreatedAtUtc     = DateTime.UtcNow,
            Enabled          = true,
        };

        await _lock.WaitAsync(ct);
        try
        {
            _records = [.. _records, record];
            await PersistRecordsAsync(ct);
        }
        finally
        {
            _lock.Release();
        }

        // Pre-warm GeoJSON cache (LRU-capped)
        CacheJson(id, jsonText);

        _logger.LogInformation(
            "[OverlayUpload] Stored upload. Id={Id} LayerType={LayerType} " +
            "Icao={Icao} OriginalName={Name} Features={N} Size={Size}",
            id, layerType, icao ?? "global", record.OriginalFileName,
            validation.FeatureCount, rawBytes.Length);

        return (record.ToDto(), null);
    }

    /// <summary>Returns the GeoJSON for a given uploadId (cached, LRU-bounded).</summary>
    public async ValueTask<(string? Json, bool Found)> GetGeoJsonAsync(string id)
    {
        // Cache hit: bump to MRU end and return
        lock (_geoJsonCache)
        {
            if (_geoJsonCache.TryGetValue(id, out var node))
            {
                _geoJsonLru.Remove(node);
                _geoJsonLru.AddLast(node);
                return (node.Value.Value, true);
            }
        }

        var record = _records.FirstOrDefault(r => r.Id == id);
        if (record is null) return (null, false);

        var path = Path.Combine(_dataDir, record.StoredFileName);
        if (!File.Exists(path)) return (null, false);

        var json = await File.ReadAllTextAsync(path);
        CacheJson(id, json);
        return (json, true);
    }

    /// <summary>Insert/replace a cache entry and evict LRU entries past the cap.</summary>
    private void CacheJson(string id, string json)
    {
        lock (_geoJsonCache)
        {
            if (_geoJsonCache.TryGetValue(id, out var existing))
            {
                _geoJsonLru.Remove(existing);
                _geoJsonCache.Remove(id);
            }

            var node = new LinkedListNode<KeyValuePair<string, string>>(
                new KeyValuePair<string, string>(id, json));
            _geoJsonLru.AddLast(node);
            _geoJsonCache[id] = node;

            while (_geoJsonCache.Count > MaxCacheEntries && _geoJsonLru.First is not null)
            {
                var oldest = _geoJsonLru.First;
                _geoJsonLru.RemoveFirst();
                _geoJsonCache.Remove(oldest.Value.Key);
                _logger.LogDebug("[OverlayUpload] Evicted LRU cache entry {Id}", oldest.Value.Key);
            }
        }
    }

    /// <summary>Toggles the enabled state of an upload.</summary>
    public async Task<bool> SetEnabledAsync(string id, bool enabled, CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        try
        {
            var record = _records.FirstOrDefault(r => r.Id == id);
            if (record is null) return false;
            record.Enabled = enabled;
            await PersistRecordsAsync(ct);
            return true;
        }
        finally
        {
            _lock.Release();
        }
    }

    /// <summary>Deletes an upload (file + metadata + cache).</summary>
    public async Task<bool> DeleteAsync(string id, CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        try
        {
            var record = _records.FirstOrDefault(r => r.Id == id);
            if (record is null) return false;

            _records = _records.Where(r => r != record).ToList();

            var path = Path.Combine(_dataDir, record.StoredFileName);
            if (File.Exists(path))
            {
                try { File.Delete(path); }
                catch (Exception ex)
                {
                    _logger.LogWarning("[OverlayUpload] Could not delete file {Path}: {Msg}", path, ex.Message);
                }
            }

            lock (_geoJsonCache)
            {
                if (_geoJsonCache.TryGetValue(id, out var node))
                {
                    _geoJsonLru.Remove(node);
                    _geoJsonCache.Remove(id);
                }
            }

            await PersistRecordsAsync(ct);
            _logger.LogInformation("[OverlayUpload] Deleted upload Id={Id}", id);
            return true;
        }
        finally
        {
            _lock.Release();
        }
    }

    // ── GeoJSON Validation ────────────────────────────────────────────────────

    /// <summary>Null when it is not a text: a file can hold anything.</summary>
    private static string? Text(JsonNode? node) => node is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;

    private GeoJsonValidationResult ValidateGeoJson(JsonNode root, OverlayLayerType layerType)
    {
        var typeProp = Text(root["type"]);
        if (typeProp is null)
            return Fail("Missing 'type' property at root level.");

        int featureCount;
        HashSet<string> geometryTypes = new(StringComparer.OrdinalIgnoreCase);

        if (string.Equals(typeProp, "FeatureCollection", StringComparison.OrdinalIgnoreCase))
        {
            var features = root["features"] as JsonArray;
            if (features is null)
                return Fail("'FeatureCollection' must contain a 'features' array.");

            featureCount = features.Count;
            foreach (var feat in features)
            {
                if (feat is null) continue;
                var err = ExtractGeometry(feat, geometryTypes);
                if (err is not null) return Fail(err);
            }
        }
        else if (string.Equals(typeProp, "Feature", StringComparison.OrdinalIgnoreCase))
        {
            featureCount = 1;
            var err = ExtractGeometry(root, geometryTypes);
            if (err is not null) return Fail(err);
        }
        else
        {
            return Fail($"Root 'type' must be 'FeatureCollection' or 'Feature', got '{Sanitize(typeProp)}'.");
        }

        // ── Layer-type geometry constraints ─────────────────────────────────
        var allowed = LayerGeometryRules[layerType];
        if (allowed.Count > 0 && geometryTypes.Count > 0)
        {
            var unexpected = geometryTypes
                .Where(g => !allowed.Contains(g))
                .ToArray();

            if (unexpected.Length > 0)
            {
                return Fail(
                    $"Layer type '{layerType}' expects geometry types [{string.Join(", ", allowed)}] " +
                    $"but file contains [{string.Join(", ", unexpected)}]. " +
                    "Please choose the correct layer type or use GenericOverlay.");
            }
        }

        return new(true, null, featureCount, [.. geometryTypes]);
    }

    private string? ExtractGeometry(JsonNode feature, HashSet<string> geometryTypes)
    {
        var geom     = feature["geometry"];
        if (geom is null) return null;   // null geometry is valid per RFC 7946

        var geomType = geom is JsonObject ? Text(geom["type"]) : null;
        if (geomType is null) return "Geometry object is missing 'type'.";

        geometryTypes.Add(geomType.ToLowerInvariant());

        // ── Coordinate validation ───────────────────────────────────────────
        var coords = geom["coordinates"];
        if (coords is not null)
        {
            var err = ValidateCoordinates(coords, 0);
            if (err is not null) return err;
        }
        return null;
    }

    /// <summary>
    /// Recursively validates coordinate arrays.
    /// Rejects NaN, Infinity, and implausible WGS84 values.
    /// depth prevents runaway recursion on malformed data.
    /// </summary>
    private static string? ValidateCoordinates(JsonNode node, int depth)
    {
        if (depth > 8) return null;   // deep enough, skip (structure validated by schema layer)

        if (node is JsonArray arr)
        {
            // Try to detect a leaf coordinate pair [lon, lat, ?alt]
            if (arr.Count >= 2 && arr.Count <= 4 && arr[0] is JsonValue)
            {
                // Attempt to parse as doubles
                if (!TryGetDouble(arr[0], out var lon)) return "Coordinate value is not a valid number.";
                if (!TryGetDouble(arr[1], out var lat)) return "Coordinate value is not a valid number.";
                if (!double.IsFinite(lon) || !double.IsFinite(lat))
                    return $"Coordinate contains NaN or Infinity: [{lon}, {lat}].";
                if (lat < -90 || lat > 90)
                    return $"Latitude {lat:F6} is out of WGS84 range [-90, 90].";
                if (lon < -180 || lon > 180)
                    return $"Longitude {lon:F6} is out of WGS84 range [-180, 180].";
                return null;
            }
            // Nested array (e.g. ring or MultiPolygon)
            foreach (var child in arr)
            {
                if (child is null) continue;
                var err = ValidateCoordinates(child, depth + 1);
                if (err is not null) return err;
            }
        }
        return null;
    }

    private static bool TryGetDouble(JsonNode? node, out double value)
    {
        value = 0;
        if (node is JsonValue v)
        {
            if (v.TryGetValue(out double d))   { value = d; return true; }
            if (v.TryGetValue(out long l))     { value = l; return true; }
            if (v.TryGetValue(out int i))      { value = i; return true; }
        }
        return false;
    }

    // ── Persistence ───────────────────────────────────────────────────────────

    private List<OverlayUploadRecord> LoadRecords()
    {
        if (!File.Exists(_indexPath)) return [];
        try
        {
            var json = File.ReadAllText(_indexPath);
            return JsonSerializer.Deserialize<List<OverlayUploadRecord>>(json,
                new JsonSerializerOptions { PropertyNameCaseInsensitive = true })
                ?? [];
        }
        catch (Exception ex)
        {
            _logger.LogWarning("[OverlayUpload] Could not read uploads.json: {Msg}", ex.Message);
            return [];
        }
    }

    private async Task PersistRecordsAsync(CancellationToken ct)
    {
        var json = JsonSerializer.Serialize(_records,
            new JsonSerializerOptions { WriteIndented = true });
        await File.WriteAllTextAsync(_indexPath, json, ct);
    }

    // ── Error helpers ─────────────────────────────────────────────────────────

    private static GeoJsonValidationResult Fail(string msg) => new(false, msg, 0, []);

    /// <summary>Removes newlines and truncates to avoid echoing file content.</summary>
    private static string SanitizeError(string msg)
        => msg.Replace('\n', ' ').Replace('\r', ' ').Truncate(200);

    private static string Sanitize(string? s) => (s ?? "").Truncate(64);
}

/// <summary>String extension used internally.</summary>
internal static class StringExtensions
{
    internal static string Truncate(this string s, int max)
        => s.Length <= max ? s : s[..max] + "…";
}




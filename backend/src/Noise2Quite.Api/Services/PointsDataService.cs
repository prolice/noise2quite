using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Manages the virtual noise points loaded from (and persisted back to)
/// virtual_noise_points_ebci.json.
///
/// Supports full CRUD.  All mutating operations re-write the source JSON file
/// so changes survive a process restart.
/// Thread-safety: a ReaderWriterLockSlim protects the in-memory list.
/// </summary>
public sealed class PointsDataService
{
    private static readonly JsonSerializerOptions _readOptions = new()
    {
        PropertyNameCaseInsensitive    = true,
        UnmappedMemberHandling         = JsonUnmappedMemberHandling.Skip,
    };

    private static readonly JsonSerializerOptions _writeOptions = new()
    {
        WriteIndented          = true,
        PropertyNamingPolicy   = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    private string                   _filePath;
    private AirportReferenceOptions  _airport;
    private readonly ILogger<PointsDataService> _log;

    // In-memory mutable list – protected by _rwl
    private readonly List<VirtualNoisePoint> _raw = [];
    private readonly ReaderWriterLockSlim _rwl    = new();

    public PointsDataService(
        ILogger<PointsDataService>     logger,
        IOptions<TrafficPollerOptions> opts,
        ResourcePathResolver           resolver)
    {
        _log     = logger;
        _airport = opts.Value.AirportReference;

        _filePath = resolver.VirtualNoisePointsFile("ebci");

        if (!File.Exists(_filePath))
        {
            logger.LogError("[PointsData] Virtual noise points file not found at {Path}", _filePath);
            return;
        }

        var json     = File.ReadAllText(_filePath);
        var loaded   = JsonSerializer.Deserialize<VirtualNoisePoint[]>(json, _readOptions) ?? [];
        _raw.AddRange(loaded);

        logger.LogInformation("[PointsData] Loaded {Count} virtual noise points from {File}",
            _raw.Count, _filePath);
    }

    // ── Runtime reload (airport switch) ───────────────────────────────────────

    /// <summary>
    /// Replaces the in-memory point list from the given JSON file.
    /// Also updates the airport reference lat/lon used for radius computation.
    /// Returns the number of points loaded.  Called by AirportSwitchService.
    /// </summary>
    public int LoadFromFile(string filePath, double airportLat, double airportLon)
    {
        var json   = File.ReadAllText(filePath);
        var loaded = JsonSerializer.Deserialize<VirtualNoisePoint[]>(json, _readOptions) ?? [];

        _rwl.EnterWriteLock();
        try
        {
            _raw.Clear();
            _raw.AddRange(loaded);
            MoveAirport(airportLat, airportLon);
            _filePath = filePath;
        }
        finally { _rwl.ExitWriteLock(); }

        _log.LogInformation("[PointsDataService] Runtime reload: {Count} points from {File}",
            loaded.Length, filePath);
        return loaded.Length;
    }

    /// <summary>The radii depend on the distance to this airport (called under write lock).</summary>
    private void MoveAirport(double lat, double lon) => _airport = new AirportReferenceOptions
    {
        Lat             = lat,
        Lon             = lon,
        BaseRadiusKm    = _airport.BaseRadiusKm,
        MaxRadiusKm     = _airport.MaxRadiusKm,
        MinRadiusKm     = _airport.MinRadiusKm,
        NearThresholdKm = _airport.NearThresholdKm,
        FarThresholdKm  = _airport.FarThresholdKm,
    };

    /// <summary>Removes all points from memory (called when no VNP file exists for the airport).</summary>
    public void Clear(double airportLat, double airportLon)
    {
        _rwl.EnterWriteLock();
        try { _raw.Clear(); MoveAirport(airportLat, airportLon); }
        finally { _rwl.ExitWriteLock(); }
        _log.LogInformation("[PointsDataService] All points cleared.");
    }

    // ── Read ──────────────────────────────────────────────────────────────────

    public GeoJsonFeatureCollection<PointProperties> GetFeatureCollection()
    {
        _rwl.EnterReadLock();
        try
        {
            var features = _raw
                .Where(p => p.Enabled)
                .Select(p => ToFeature(p))
                .ToList()
                .AsReadOnly();
            return new(GeoJsonType.FeatureCollection, features);
        }
        finally { _rwl.ExitReadLock(); }
    }

    public GeoJsonFeature<PointProperties>? GetById(string id)
    {
        _rwl.EnterReadLock();
        try
        {
            var p = _raw.FirstOrDefault(x =>
                string.Equals(x.Id, id, StringComparison.OrdinalIgnoreCase));
            return p is null ? null : ToFeature(p);
        }
        finally { _rwl.ExitReadLock(); }
    }

    /// <summary>Returns ALL points (including disabled) for the CRUD admin list.</summary>
    public IReadOnlyList<VirtualNoisePoint> GetAllRaw()
    {
        _rwl.EnterReadLock();
        try { return _raw.ToList().AsReadOnly(); }
        finally { _rwl.ExitReadLock(); }
    }

    // ── Write ─────────────────────────────────────────────────────────────────

    /// <summary>Add a new point.  Returns false if the ID already exists.</summary>
    public bool Create(VirtualNoisePoint point)
    {
        _rwl.EnterWriteLock();
        try
        {
            if (_raw.Any(p => string.Equals(p.Id, point.Id, StringComparison.OrdinalIgnoreCase)))
                return false;
            _raw.Add(point);
            Persist();
            return true;
        }
        finally { _rwl.ExitWriteLock(); }
    }

    /// <summary>Update an existing point.  Returns false when not found.</summary>
    public bool Update(VirtualNoisePoint point)
    {
        _rwl.EnterWriteLock();
        try
        {
            var idx = _raw.FindIndex(p =>
                string.Equals(p.Id, point.Id, StringComparison.OrdinalIgnoreCase));
            if (idx < 0) return false;
            _raw[idx] = point;
            Persist();
            return true;
        }
        finally { _rwl.ExitWriteLock(); }
    }

    /// <summary>Delete a point by ID.  Returns false when not found.</summary>
    public bool Delete(string id)
    {
        _rwl.EnterWriteLock();
        try
        {
            var idx = _raw.FindIndex(p =>
                string.Equals(p.Id, id, StringComparison.OrdinalIgnoreCase));
            if (idx < 0) return false;
            _raw.RemoveAt(idx);
            Persist();
            return true;
        }
        finally { _rwl.ExitWriteLock(); }
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    private GeoJsonFeature<PointProperties> ToFeature(VirtualNoisePoint p)
    {
        return new GeoJsonFeature<PointProperties>(
            Type:       GeoJsonType.Feature,
            Geometry:   new PointGeometry(GeometryType.Point, [p.Lon, p.Lat]),
            Properties: new PointProperties(
                Id:                p.Id,
                Name:              p.Name,
                NoiseLevel:        null,
                Category:          null,
                MeasuredAt:        null,
                Enabled:           p.Enabled,
                InfluenceRadiusKm: InfluenceRadiusKm(p)));
    }

    /// <summary>
    /// Radius (km) within which a point hears an aircraft: its own value when it has one,
    /// otherwise from its distance to the active airport. Used by the map and by the noise
    /// model. By default every point gets 5 km.
    /// </summary>
    public double InfluenceRadiusKm(VirtualNoisePoint p)
        => p.InfluenceRadiusKm > 0
            ? p.InfluenceRadiusKm
            : ComputeRadius(HaversineKm(p.Lat, p.Lon, _airport.Lat, _airport.Lon));

    private double ComputeRadius(double distKm)
    {
        var a = _airport;
        if (distKm <= a.NearThresholdKm) return a.MaxRadiusKm;
        if (distKm >= a.FarThresholdKm)  return a.MinRadiusKm;
        var t = (distKm - a.NearThresholdKm) / (a.FarThresholdKm - a.NearThresholdKm);
        return a.MaxRadiusKm + t * (a.MinRadiusKm - a.MaxRadiusKm);
    }

    /// <summary>Serialise the current list back to the JSON file (called under write lock).</summary>
    private void Persist()
    {
        try
        {
            var json = JsonSerializer.Serialize(_raw, _writeOptions);
            File.WriteAllText(_filePath, json);
            _log.LogInformation("[PointsDataService] Persisted {Count} points to {File}",
                _raw.Count, _filePath);
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[PointsDataService] Failed to persist points to {File}", _filePath);
        }
    }

    private static double HaversineKm(double lat1, double lon1, double lat2, double lon2)
    {
        const double r = 6371.0;
        var dLat = (lat2 - lat1) * Math.PI / 180.0;
        var dLon = (lon2 - lon1) * Math.PI / 180.0;
        var a    = Math.Sin(dLat / 2) * Math.Sin(dLat / 2)
                 + Math.Cos(lat1 * Math.PI / 180.0) * Math.Cos(lat2 * Math.PI / 180.0)
                 * Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
        return r * 2.0 * Math.Atan2(Math.Sqrt(a), Math.Sqrt(1 - a));
    }
}

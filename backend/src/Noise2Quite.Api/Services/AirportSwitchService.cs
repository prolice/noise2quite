using System.Text.Json;
using System.Text.Json.Serialization;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Manages the currently active airport at runtime.
///
/// Responsibilities:
///   • Holds the <see cref="ActiveAirport"/> instance (thread-safe reads/writes).
///   • Resolves the VNP JSON file path for any airport ICAO code.
///   • Reloads <see cref="PointsDataService"/> when the active airport changes.
///   • Exposes the bbox so TrafficPollerService can read it dynamically.
///
/// Default airport: EBCI (Brussels South Charleroi) — matches the existing
/// hard-coded values in appsettings.json and MONITORING_BBOX on the frontend.
/// </summary>
public sealed class AirportSwitchService
{
    private static readonly JsonSerializerOptions _readOpts = new()
    {
        PropertyNameCaseInsensitive = true,
        UnmappedMemberHandling      = JsonUnmappedMemberHandling.Skip,
    };

    private readonly AirportsDatService            _airports;
    private readonly PointsDataService             _points;
    private readonly NoiseHistoryService           _history;
    private readonly ILogger<AirportSwitchService> _log;
    private readonly string                        _vnpDir;

    /// <summary>Protects reads/writes to <see cref="_active"/>.</summary>
    private readonly ReaderWriterLockSlim _rwl = new();
    private ActiveAirport _active;

    public AirportSwitchService(
        AirportsDatService            airports,
        PointsDataService             points,
        NoiseHistoryService           history,
        ILogger<AirportSwitchService> log,
        ResourcePathResolver          resolver)
    {
        _airports = airports;
        _points   = points;
        _history  = history;
        _log      = log;

        // VNP files live in <AppBaseDir>/resources/virtualNoisePoints/ at runtime
        _vnpDir = resolver.VirtualNoisePointsDir;

        // Seed with EBCI defaults that match appsettings.json
        _active = new ActiveAirport();
        _log.LogInformation(
            "[AirportSwitch] Initialised with default airport EBCI " +
            "(lat={Lat}, lon={Lon}, radius={R} km).",
            _active.Lat, _active.Lon, _active.RadiusKm);
    }

    // ── Public read ───────────────────────────────────────────────────────────

    /// <summary>Current active airport snapshot (thread-safe copy).</summary>
    public ActiveAirport Current
    {
        get
        {
            _rwl.EnterReadLock();
            try { return _active; }
            finally { _rwl.ExitReadLock(); }
        }
    }

    /// <summary>
    /// Returns the VNP JSON file path for the given ICAO code, or null when not found.
    /// Convention: virtual_noise_points_{icao-lower}.json
    /// </summary>
    public string? ResolveVnpFilePath(string icao)
    {
        var name = $"virtual_noise_points_{icao.ToLowerInvariant()}.json";
        var path = Path.Combine(_vnpDir, name);
        return File.Exists(path) ? path : null;
    }

    /// <summary>Lists ICAO codes for which a VNP file exists in the resources folder.</summary>
    public IReadOnlyList<string> ListAvailableVnpIcaos()
    {
        if (!Directory.Exists(_vnpDir)) return [];
        return Directory
            .GetFiles(_vnpDir, "virtual_noise_points_*.json")
            .Select(f => Path.GetFileNameWithoutExtension(f)
                            .Replace("virtual_noise_points_", "", StringComparison.OrdinalIgnoreCase)
                            .ToUpperInvariant())
            .OrderBy(x => x)
            .ToList()
            .AsReadOnly();
    }

    // ── Switch airport ────────────────────────────────────────────────────────

    /// <summary>
    /// Switches to the specified airport ICAO code.
    /// <list type="bullet">
    ///   <item>Looks up the airport in airports.dat (falls back to custom lat/lon when not found).</item>
    ///   <item>Recomputes the bounding box.</item>
    ///   <item>Reloads <see cref="PointsDataService"/> from the matching VNP JSON file.</item>
    /// </list>
    /// Returns the new <see cref="ActiveAirportDto"/> or null when the ICAO is unknown
    /// AND no VNP file exists.
    /// </summary>
    public ActiveAirportDto? Switch(string icao, double radiusKm,
                                    double? customLat = null, double? customLon = null)
    {
        icao = icao.Trim().ToUpperInvariant();

        // 1. Look up airport record
        var record = _airports.FindByIcao(icao);

        double lat = customLat ?? record?.Lat ?? _active.Lat;
        double lon = customLon ?? record?.Lon ?? _active.Lon;

        if (record is null && customLat is null)
        {
            _log.LogWarning(
                "[AirportSwitch] ICAO '{Icao}' not found in airports.dat — " +
                "will use current position ({Lat},{Lon}) if no custom coords provided.",
                icao, lat, lon);
        }

        if (record?.ElevationM is null)
            _log.LogWarning(
                "[AirportSwitch] No elevation known for '{Icao}' — using sea level, noise levels will be too low on high ground.",
                icao);

        // 2. Build the new active airport object
        var next = new ActiveAirport
        {
            Icao     = icao,
            Name     = record?.Name     ?? icao,
            City     = record?.City     ?? string.Empty,
            Country  = record?.Country  ?? string.Empty,
            Timezone = record?.Timezone ?? string.Empty,
            Lat      = lat,
            Lon      = lon,
            RadiusKm = Math.Max(10, Math.Min(300, radiusKm)),
            ElevationM = record?.ElevationM ?? 0.0,
            // airports.dat does not have it. Others use the pressure altitude and the QNH.
            GeoidUndulationM = icao == "EBCI" ? ActiveAirport.EbciGeoidUndulationM : null,
        };
        next.RecomputeBbox();

        // 3. Reload VNP points for the new airport
        var vnpPath   = ResolveVnpFilePath(icao);
        var vnpCount  = 0;

        if (vnpPath is not null)
        {
            try
            {
                vnpCount = _points.Load(icao, vnpPath, next.Lat, next.Lon);
                _log.LogInformation(
                    "[AirportSwitch] Loaded {Count} VNP from {File}.", vnpCount, vnpPath);
            }
            catch (Exception ex)
            {
                _log.LogError(ex,
                    "[AirportSwitch] Failed to load VNP from '{File}'.", vnpPath);
            }
        }
        else
        {
            _log.LogWarning(
                "[AirportSwitch] No VNP file for ICAO '{Icao}' — only the points added online.", icao);
            vnpCount = _points.Load(icao, null, next.Lat, next.Lon);
        }

        // 4. Reset noise history so stale point IDs from the previous airport
        //    are not served while the new airport's points start accumulating.
        _history.Reset();

        // 5. Commit atomically
        _rwl.EnterWriteLock();
        try { _active = next; }
        finally { _rwl.ExitWriteLock(); }

        _log.LogInformation(
            "[AirportSwitch] Active airport → {Icao} ({Name}), " +
            "bbox: [{Lamin},{Lomin},{Lamax},{Lomax}], {VnpCount} VNPs, history reset.",
            next.Icao, next.Name, next.Lamin, next.Lomin, next.Lamax, next.Lomax, vnpCount);

        return BuildDto(next, vnpPath is not null, vnpCount);
    }

    /// <summary>Returns the DTO representation of the current active airport.</summary>
    public ActiveAirportDto CurrentDto()
    {
        var a = Current;
        var vnpPath  = ResolveVnpFilePath(a.Icao);
        var vnpCount = _points.VisibleTo(null).Count;
        return BuildDto(a, vnpPath is not null, vnpCount);
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private static ActiveAirportDto BuildDto(
        ActiveAirport a, bool hasVnpFile, int vnpCount) =>
        new(a.Icao, a.Name, a.City, a.Country,
            a.Lat, a.Lon, a.RadiusKm,
            a.Lamin, a.Lomin, a.Lamax, a.Lomax,
            hasVnpFile, vnpCount, a.Timezone);
}


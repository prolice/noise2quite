using System.Collections.Concurrent;
using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

public enum PointChange { Done, NotFound, Exists, LimitReached }

/// <summary>
/// The virtual noise points of the airport of the request (<see cref="Airports.Current"/>): those of the shipped file, with the changes and
/// the additions kept in the database (a new version of the application replaces the file).
///
/// A point with an owner is private: whoever reads points for a person has to give that person,
/// and gets the public points and their own. Only the computation uses <see cref="GetAllRaw"/>.
/// </summary>
public sealed class PointsDataService
{
    public const int DefaultMaxPerUser = 2;
    public const int HighestMaxPerUser = 50;
    /// <summary>
    /// Life of a temporary point once its owner has closed the site without signing out. An open page
    /// renews its token, and this delay, every quarter of an hour.
    /// </summary>
    public static readonly TimeSpan TemporaryLife = TimeSpan.FromHours(1);
    private const string MaxPerUserKey = "points.maxPrivatePerUser";

    private static readonly JsonSerializerOptions _readOptions = new()
    {
        PropertyNameCaseInsensitive    = true,
        UnmappedMemberHandling         = JsonUnmappedMemberHandling.Skip,
    };

    private readonly ILogger<PointsDataService> _log;
    private readonly IServiceScopeFactory?      _scopes;

    private readonly ResourcePathResolver       _files;
    private readonly Airports                   _airports;
    private readonly AirportReferenceOptions    _radii;

    /// <summary>One change at a time, database included. Reading needs no lock: a list is replaced, never changed.</summary>
    private readonly object _gate = new();
    /// <summary>The points of each airport asked for, those of its file apart.</summary>
    private readonly ConcurrentDictionary<string, (IReadOnlyList<VirtualNoisePoint> Shipped, IReadOnlyList<VirtualNoisePoint> All)> _byAirport = new(StringComparer.OrdinalIgnoreCase);
    private volatile bool _databaseReady;

    private string _icao => _airports.Current.Icao;
    private IReadOnlyList<VirtualNoisePoint> _raw     => Here.All;
    private IReadOnlyList<VirtualNoisePoint> _shipped => Here.Shipped;

    /// <param name="scopes">Without it, only the points of the files.</param>
    public PointsDataService(
        ILogger<PointsDataService>     logger,
        IOptions<TrafficPollerOptions> opts,
        ResourcePathResolver           resolver,
        Airports                       airports,
        IServiceScopeFactory?          scopes = null)
    {
        (_log, _files, _airports, _scopes, _radii) = (logger, resolver, airports, scopes, opts.Value.AirportReference);
    }

    // ── Loading ───────────────────────────────────────────────────────────────

    private (IReadOnlyList<VirtualNoisePoint> Shipped, IReadOnlyList<VirtualNoisePoint> All) Here
    {
        get
        {
            var icao = _icao;
            if (_byAirport.TryGetValue(icao, out var known)) return known;
            lock (_gate) return _byAirport.TryGetValue(icao, out known) ? known : _byAirport[icao] = Read(icao);
        }
    }

    /// <summary>The file of the airport, which it may not have, with what the database changes.</summary>
    private (IReadOnlyList<VirtualNoisePoint>, IReadOnlyList<VirtualNoisePoint>) Read(string icao)
    {
        var file = _files.VirtualNoisePointsFile(icao);
        IReadOnlyList<VirtualNoisePoint> shipped = File.Exists(file) ? ReadFile(file) : [];
        if (_scopes is null || !_databaseReady) return (shipped, shipped);
        var saved   = InDb(db => db.NoisePoints.AsNoTracking().Where(p => p.Airport == icao).ToList());
        var changed = saved.Where(p => p.OwnerId is null).ToDictionary(p => p.PointId, StringComparer.OrdinalIgnoreCase);
        var kept    = shipped.Select(p => changed.Remove(p.Id, out var row) ? row.Deleted ? null : Model(row) : p).OfType<VirtualNoisePoint>().ToList();
        return (shipped, kept
            .Concat(changed.Values.Where(p => !p.Deleted).Select(Model))
            .Concat(saved.Where(p => p.OwnerId is not null).Select(Model))
            .ToList());
    }

    /// <summary>For Noise2Quite.TrackAgent, which has no database: the public points as the site gives them.</summary>
    public void Use(IReadOnlyList<VirtualNoisePoint> points)
    {
        if (_scopes is not null) throw new InvalidOperationException("The points come from the database.");
        _byAirport[_icao] = (points, points);
    }

    /// <summary>Name under which the noise of this point is saved.</summary>
    public string SeriesOf(string airport, VirtualNoisePoint p) => NoiseSeries.Of(airport, p, ConeOf(p));

    /// <summary>Reads the database again: at the start, and after an account was deleted with its points.</summary>
    public void Reload()
    {
        if (_scopes is null) return;
        lock (_gate)
        {
            _databaseReady = true;
            InDb(db =>
            {
                var now = Now;
                return db.NoisePoints.Where(p => p.ExpiresUtc <= now).ExecuteDelete();
            });
            // Replaced, not emptied: somebody reads them meanwhile.
            foreach (var icao in _byAirport.Keys) _byAirport[icao] = Read(icao);
        }
    }

    private static VirtualNoisePoint[] ReadFile(string path)
        => JsonSerializer.Deserialize<VirtualNoisePoint[]>(File.ReadAllText(path), _readOptions) ?? [];

    // ── Read ──────────────────────────────────────────────────────────────────

    /// <summary>Every point, those that are private included: for the computation, never for an answer.</summary>
    public IReadOnlyList<VirtualNoisePoint> GetAllRaw()
    {
        var (points, now) = (_raw, Now);
        return points.Any(p => p.ExpiresUtc <= now) ? points.Where(p => !(p.ExpiresUtc <= now)).ToList() : points;
    }

    /// <summary>What this person may see, disabled points included. Null: a visitor.</summary>
    public IReadOnlyList<VirtualNoisePoint> VisibleTo(string? viewer)
        => GetAllRaw().Where(p => p.IsPublic || p.OwnerId == viewer).ToList();

    public VirtualNoisePoint? Find(string id, string? viewer)
        => VisibleTo(viewer).FirstOrDefault(p => p.Id.Equals(id, StringComparison.OrdinalIgnoreCase));

    public GeoJsonFeatureCollection<PointProperties> GetFeatureCollection(string? viewer = null)
        => new(GeoJsonType.FeatureCollection, VisibleTo(viewer).Where(p => p.Enabled).Select(ToFeature).ToList());

    public GeoJsonFeature<PointProperties>? GetById(string id, string? viewer = null)
        => Find(id, viewer) is { } p ? ToFeature(p) : null;

    // ── Write ─────────────────────────────────────────────────────────────────

    /// <summary>
    /// Adds a point: public, with the id asked, or private to its owner, with an id chosen here. An
    /// id already taken would tell that somebody else has such a point.
    /// </summary>
    public (PointChange Result, VirtualNoisePoint? Point) Create(VirtualNoisePoint point, bool temporary = false)
    {
        lock (_gate)
        {
            if (temporary) point = point with { ExpiresUtc = NextEnd };
            if (point.OwnerId is { } owner)
            {
                if (PrivateCount(owner) >= MaxPerUser) return (PointChange.LimitReached, null);
                point = point with { Id = $"P-{RandomNumberGenerator.GetHexString(10)}" };
            }
            if (_raw.Any(p => p.Id.Equals(point.Id, StringComparison.OrdinalIgnoreCase))) return (PointChange.Exists, null);
            Save(point);
            return (PointChange.Done, point);
        }
    }

    /// <summary>Replaces several points, all of them or none.</summary>
    public void Update(IReadOnlyList<VirtualNoisePoint> changed)
    {
        lock (_gate)
        {
            NeedsDatabase();
            InDb(db =>
            {
                foreach (var point in changed) Write(db, point, deleted: false);
                return db.SaveChanges();
            });
            Reload();
        }
    }

    /// <summary>Replaces a point, its owner included.</summary>
    public PointChange Update(VirtualNoisePoint point)
    {
        lock (_gate)
        {
            if (!_raw.Any(p => p.Id == point.Id)) return PointChange.NotFound;
            Save(point);
            return PointChange.Done;
        }
    }

    public PointChange Delete(string id)
    {
        lock (_gate)
        {
            if (_raw.FirstOrDefault(p => p.Id == id) is not { } point) return PointChange.NotFound;
            Save(point, deleted: true);
            return PointChange.Done;
        }
    }

    /// <summary>The private stations of everybody, for an administrator, with the cone in use.</summary>
    public IReadOnlyList<PrivateStation> Private()
    {
        var mine  = GetAllRaw().Where(p => !p.IsPublic).ToList();
        var ids   = mine.Select(p => p.OwnerId).Distinct().ToList();
        var names = ids.Count == 0 ? [] : InDb(db => db.Users.Where(u => ids.Contains(u.Id)).ToDictionary(u => u.Id, u => u.UserName ?? ""));
        return mine.Select(p =>
        {
            var cone = ConeOf(p);
            return new PrivateStation(p with { ConeHalfAngleDeg = cone.HalfAngle_deg, InfluenceRadiusKm = cone.Length_km }, names.GetValueOrDefault(p.OwnerId!, ""));
        }).OrderBy(p => p.Owner).ThenBy(p => p.Point.Name).ToList();
    }

    /// <summary>A private station becomes public, under another id if asked. It is then nobody's, and is kept.</summary>
    public PointChange Publish(string id, string newId, string name)
    {
        lock (_gate)
        {
            if (GetAllRaw().FirstOrDefault(p => p.Id == id && !p.IsPublic) is not { } point) return PointChange.NotFound;
            if (_raw.Any(p => p.Id != id && p.Id.Equals(newId, StringComparison.OrdinalIgnoreCase))) return PointChange.Exists;
            InDb(db =>
            {
                var row = db.NoisePoints.First(r => r.Airport == _icao && r.PointId == point.Id);
                (row.PointId, row.Name, row.OwnerId, row.ExpiresUtc) = (newId, name, null, null);
                return db.SaveChanges();
            });
            Reload();
            return PointChange.Done;
        }
    }

    /// <summary>At any airport.</summary>
    private bool HasTemporary(string owner) => _scopes is not null && InDb(db => db.NoisePoints.Any(p => p.OwnerId == owner && p.ExpiresUtc != null));

    /// <summary>The session of this person goes on: so do their temporary points.</summary>
    public void KeepTemporary(string owner)
    {
        if (!HasTemporary(owner)) return;
        lock (_gate)
        {
            var (now, end) = (Now, NextEnd);
            InDb(db => db.NoisePoints.Where(p => p.OwnerId == owner && p.ExpiresUtc > now)
                .ExecuteUpdate(p => p.SetProperty(x => x.ExpiresUtc, end)));
            Reload();
        }
    }

    /// <summary>This person signs out.</summary>
    public void EndTemporary(string owner)
    {
        if (!HasTemporary(owner)) return;
        lock (_gate)
        {
            InDb(db => db.NoisePoints.Where(p => p.OwnerId == owner && p.ExpiresUtc != null).ExecuteDelete());
            Reload();
        }
    }

    /// <summary>The saved points whose ground is not known, at every airport.</summary>
    public IReadOnlyList<VirtualNoisePoint> WithoutGround()
        => _scopes is null ? [] : InDb(db => db.NoisePoints.AsNoTracking().Where(p => p.GroundM == null && !p.Deleted).ToList()).Select(Model).ToList();

    /// <summary>Unless the point has moved meanwhile.</summary>
    public void SetGround(VirtualNoisePoint p, double groundM)
    {
        lock (_gate)
        {
            InDb(db => db.NoisePoints.Where(r => r.PointId == p.Id && r.Lat == p.Lat && r.Lon == p.Lon)
                .ExecuteUpdate(r => r.SetProperty(x => x.GroundM, groundM)));
            Reload();
        }
    }

    private static long Now     => DateTimeOffset.UtcNow.ToUnixTimeSeconds();
    private static long NextEnd => Now + (long)TemporaryLife.TotalSeconds;

    /// <summary>The database first: a point that could not be saved must not look as if it was.</summary>
    private void Save(VirtualNoisePoint p, bool deleted = false)
    {
        NeedsDatabase();
        InDb(db =>
        {
            Write(db, p, deleted);
            return db.SaveChanges();
        });
        Reload();
    }

    private void NeedsDatabase()
    {
        if (_scopes is null) throw new InvalidOperationException("The points cannot be changed without a database.");
    }

    private void Write(AppDbContext db, VirtualNoisePoint p, bool deleted)
    {
        var row = db.NoisePoints.FirstOrDefault(r => r.Airport == _icao && r.PointId == p.Id);
        if (deleted && !_shipped.Any(s => s.Id == p.Id))
        {
            if (row is not null) db.NoisePoints.Remove(row);
            return;
        }
        if (row is null) db.NoisePoints.Add(row = new NoisePoint { Airport = _icao, PointId = p.Id });
        (row.Name, row.Lat, row.Lon, row.Enabled, row.OwnerId, row.Deleted) = (p.Name, p.Lat, p.Lon, p.Enabled, p.OwnerId, deleted);
        (row.InfluenceRadiusKm, row.ConeHalfAngleDeg, row.ExpiresUtc, row.GroundM) = (p.InfluenceRadiusKm, p.ConeHalfAngleDeg, p.ExpiresUtc, p.GroundM);
        row.Settings = p.Settings == StationSettings.Default ? null : JsonSerializer.Serialize(p.Settings);
    }

    // ── Limit ─────────────────────────────────────────────────────────────────

    /// <summary>Private points that one person may have, all airports together. Lowering it removes none.</summary>
    public int MaxPerUser
    {
        get => _scopes is null ? DefaultMaxPerUser : InDb(db =>
            int.TryParse(db.AppSettings.Where(s => s.Key == MaxPerUserKey).Select(s => s.Value).FirstOrDefault(),
                NumberStyles.None, CultureInfo.InvariantCulture, out var max) ? max : DefaultMaxPerUser);
        set => InDb(db =>
        {
            ArgumentOutOfRangeException.ThrowIfNegative(value);
            ArgumentOutOfRangeException.ThrowIfGreaterThan(value, HighestMaxPerUser);
            var row = db.AppSettings.Find(MaxPerUserKey);
            if (row is null) db.AppSettings.Add(row = new AppSetting { Key = MaxPerUserKey });
            row.Value = value.ToString(CultureInfo.InvariantCulture);
            return db.SaveChanges();
        });
    }

    public int PrivateCount(string owner)
    {
        var now = Now;
        return _scopes is null ? 0 : InDb(db => db.NoisePoints.Count(p => p.OwnerId == owner && (p.ExpiresUtc == null || p.ExpiresUtc > now)));
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    private T InDb<T>(Func<AppDbContext, T> work)
    {
        using var scope = _scopes!.CreateScope();
        return work(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    private static VirtualNoisePoint Model(NoisePoint r)
        => new(r.PointId, r.Name, r.Lat, r.Lon, r.Enabled, r.InfluenceRadiusKm, r.ConeHalfAngleDeg) { OwnerId = r.OwnerId, ExpiresUtc = r.ExpiresUtc, GroundM = r.GroundM,
            Settings = r.Settings is null ? StationSettings.Default : JsonSerializer.Deserialize<StationSettings>(r.Settings)! };

    private GeoJsonFeature<PointProperties> ToFeature(VirtualNoisePoint p)
    {
        var cone = ConeOf(p);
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
                InfluenceRadiusKm: cone.Length_km,
                ConeHalfAngleDeg:  cone.HalfAngle_deg,
                IsPublic:          p.IsPublic,
                IsTemporary:       p.IsTemporary,
                GroundM:           p.GroundM) { Settings = p.Settings == StationSettings.Default ? null : p.Settings });
    }

    /// <summary>
    /// What a point listens to: its own angle and length when it has them, otherwise the
    /// default angle and a length that depends on its distance to the airport (5 km
    /// everywhere by default). Used by the map and by the noise model.
    /// </summary>
    public ListeningCone ConeOf(VirtualNoisePoint p) => new(
        p.ConeHalfAngleDeg > 0 ? p.ConeHalfAngleDeg : _radii.ConeHalfAngleDeg, InfluenceRadiusKm(p));

    private double InfluenceRadiusKm(VirtualNoisePoint p)
        => p.InfluenceRadiusKm > 0
            ? p.InfluenceRadiusKm
            : ComputeRadius(HaversineKm(p.Lat, p.Lon, _airports.Current.Lat, _airports.Current.Lon));

    private double ComputeRadius(double distKm)
    {
        var a = _radii;
        if (distKm <= a.NearThresholdKm) return a.MaxRadiusKm;
        if (distKm >= a.FarThresholdKm)  return a.MinRadiusKm;
        var t = (distKm - a.NearThresholdKm) / (a.FarThresholdKm - a.NearThresholdKm);
        return a.MaxRadiusKm + t * (a.MinRadiusKm - a.MaxRadiusKm);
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

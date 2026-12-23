namespace Noise2Quite.Api.Models;

// ─── Aircraft registry ────────────────────────────────────────────────────────

/// <summary>
/// A single row from aircraft-database-complete-2025-08.csv (OpenSky full DB).
/// Column indices are fixed; see AircraftCsvMetadataService for the mapping.
/// </summary>
public sealed record CsvAircraftRecord(
    string  Icao24,
    string? Registration,
    string? ManufacturerCode,
    string? ManufacturerName,
    string? Model,
    string? Typecode,
    string? OperatorIcao,
    string? OperatorName,
    string? Country,
    /// <summary>ICAO aircraft description, such as L2J.</summary>
    string? AircraftClass = null
);

// ─── Trajectory / track models ─────────────────────────────────────────────────

/// <summary>Quality level of the interpolated trajectory based on number of samples.</summary>
public enum TrackQuality
{
    /// <summary>Fewer than 5 real samples – straight-line only.</summary>
    Poor,
    /// <summary>5–19 samples – Catmull-Rom spline, limited smoothing.</summary>
    Improving,
    /// <summary>≥20 samples (~10 min at 30s polling) – full smoothing.</summary>
    Good,
}

/// <summary>
/// Which data tier an interpolated track was derived from.
/// <list type="bullet">
///   <item><term>Raw</term><description>Original ADS-B samples at ~30 s granularity — no resampling.</description></item>
///   <item><term>Interpolated</term><description>Raw valid points joined by a Hermite curve at 4-second steps.</description></item>
///   <item><term>SmoothedInterpolated</term><description>Gaussian pre-smoothed points joined by a Hermite curve at 4-second steps. Best physical accuracy for noise computation.</description></item>
/// </list>
/// </summary>
public enum PositionTier
{
    /// <summary>Original ADS-B samples, one per ~30 s OpenSky poll.</summary>
    Raw,
    /// <summary>4-second Catmull-Rom interpolation of raw valid points (no pre-smoothing).</summary>
    Interpolated,
    /// <summary>4-second Hermite interpolation of Gaussian pre-smoothed points.</summary>
    SmoothedInterpolated,
}

/// <summary>
/// A validated position sample ingested from OpenSky.
/// OnGround / IsOutlier flags are retained for debugging.
/// </summary>
public sealed record TrajectoryPoint(
    DateTime TimestampUtc,
    double   Lat,
    double   Lon,
    double?  AltM,
    double?  SpeedMs,
    double?  TrackDeg,
    bool     OnGround,
    bool     IsOutlier,
    /// <summary>Reported vertical rate (m/s, positive = climbing), or null.</summary>
    double?  VerticalRateMs = null
);

/// <summary>
/// Per-aircraft sliding-window track.
/// Thread-safety: the Points list is only mutated under a per-aircraft lock
/// held by <see cref="Services.TrajectoryStoreService"/>.
/// </summary>
public sealed class AircraftTrajectory
{
    public string                  Icao24       { get; }
    public List<TrajectoryPoint>   Points       { get; } = [];

    /// <summary>
    /// Cached list of non-outlier, airborne points — the input for tier 2
    /// (<see cref="PositionTier.Interpolated"/>).
    /// Rebuilt after every ingest alongside <see cref="SmoothedPoints"/>.
    /// Null until the first ingest pass has completed.
    /// </summary>
    public List<TrajectoryPoint>?  ValidPoints  { get; set; }

    /// <summary>
    /// Smoothed valid-point list, rebuilt after every ingest by
    /// <see cref="Services.PathSmootherService"/>.
    /// Null until the first smoothing pass has completed.
    /// Consumers should prefer this list (tier 3 / <see cref="PositionTier.SmoothedInterpolated"/>)
    /// when non-null; fall back to <see cref="ValidPoints"/> (tier 2) otherwise.
    /// </summary>
    public List<TrajectoryPoint>?  SmoothedPoints { get; set; }

    /// <summary>
    /// Airborne points every consumer must use, at <paramref name="level"/> or at the next
    /// one down that has data. Rejected samples only come back at <see cref="PositionTier.Raw"/>,
    /// when it is chosen. Call it with the trajectory locked.
    /// </summary>
    public (IReadOnlyList<TrajectoryPoint> Points, PositionTier Tier) Airborne(PositionTier level)
    {
        if (level == PositionTier.Raw)
            return (Points.Where(p => !p.OnGround).ToList(), PositionTier.Raw);
        if (level == PositionTier.SmoothedInterpolated && SmoothedPoints is { Count: > 1 })
            return (SmoothedPoints, PositionTier.SmoothedInterpolated);
        return (ValidPoints ?? Points.Where(p => !p.IsOutlier && !p.OnGround).ToList(), PositionTier.Interpolated);
    }

    /// <summary>
    /// Same as <see cref="Airborne"/> between two instants, with the samples on the ground
    /// kept in place.
    /// </summary>
    public IReadOnlyList<TrajectoryPoint> WithGround(PositionTier level, DateTime fromUtc, DateTime toUtc)
    {
        bool Inside(TrajectoryPoint p) => p.TimestampUtc >= fromUtc && p.TimestampUtc <= toUtc;
        if (level == PositionTier.Raw) return Points.Where(Inside).ToList();

        var airborne = new Dictionary<DateTime, TrajectoryPoint>();
        foreach (var p in Airborne(level).Points.Where(Inside)) airborne[p.TimestampUtc] = p;
        return Points.Where(p => !p.IsOutlier && Inside(p))
            .Select(p => !p.OnGround && airborne.TryGetValue(p.TimestampUtc, out var q) ? q : p)
            .ToList();
    }

    public DateTime                FirstSeenUtc { get; set; }
    public DateTime                LastSeenUtc  { get; set; }

    public AircraftTrajectory(string icao24, DateTime firstSeen)
    {
        Icao24       = icao24;
        FirstSeenUtc = firstSeen;
        LastSeenUtc  = firstSeen;
    }
}

/// <summary>A single 4-second interpolated position generated by <see cref="Services.TrajectoryInterpolationService"/>.</summary>
public sealed record InterpolatedPoint(
    DateTime      TimestampUtc,
    double        Lat,
    double        Lon,
    double?       AltM,
    double?       HeadingDeg,
    TrackQuality  Quality,
    PositionTier  Tier = PositionTier.Interpolated,
    // Only set at the raw level, where nothing can be derived from the next position.
    double?       SpeedMs = null,
    double?       VerticalRateMs = null,
    bool          OnGround = false
);

// ─── Outlier filter options ────────────────────────────────────────────────────

/// <summary>Configurable thresholds for <see cref="Services.OutlierFilterService"/>.</summary>
public sealed class OutlierFilterOptions
{
    public const string Section = "OutlierFilter";

    /// <summary>Maximum plausible true airspeed (m/s). Default ≈ 680 kt.</summary>
    public double MaxSpeedMs { get; init; } = 350.0;

    /// <summary>Maximum plausible barometric altitude (metres).</summary>
    public double MaxAltitudeM { get; init; } = 15_000.0;

    /// <summary>
    /// Conservative flat distance cap (km) used <i>only</i> when no time delta is
    /// available between two samples. Normal samples use
    /// <see cref="MaxImpliedSpeedKmPerMin"/> so a brief coverage gap does not
    /// cause a legitimate transit to be rejected.
    /// </summary>
    public double MaxPositionJumpKm { get; init; } = 200.0;

    /// <summary>
    /// Maximum plausible implied speed (km/min) between two consecutive samples.
    /// Civil traffic tops out at 15 to 17 km/min over the ground, with a strong tailwind.
    /// </summary>
    public double MaxImpliedSpeedKmPerMin { get; init; } = 25.0;

    /// <summary>
    /// Distance (km) always allowed on top of the speed limit: times are whole seconds, so the
    /// implied speed means little over a few seconds.
    /// </summary>
    public double JumpToleranceKm { get; init; } = 1.0;

    /// <summary>When true, aircraft reported as on-ground are silently dropped from noise computation but kept in trajectory.</summary>
    public bool DropOnGroundFromNoise { get; init; } = true;
}


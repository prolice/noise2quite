namespace Noise2Quite.Api.Models;

// ─── GeoJSON RFC 7946 model types ─────────────────────────────────────────────

/// <summary>GeoJSON geometry types supported by this API.</summary>
public enum GeometryType { Point }

/// <summary>Root GeoJSON object types supported by this API.</summary>
public enum GeoJsonType { Feature, FeatureCollection }

/// <summary>A GeoJSON Point geometry.</summary>
public sealed record PointGeometry(
    GeometryType Type,
    double[]     Coordinates   // [longitude, latitude, (optional elevation)]
);

/// <summary>A single GeoJSON Feature with a Point geometry and typed properties.</summary>
public sealed record GeoJsonFeature<TProperties>(
    GeoJsonType      Type,
    PointGeometry    Geometry,
    TProperties      Properties
);

/// <summary>A GeoJSON FeatureCollection.</summary>
public sealed record GeoJsonFeatureCollection<TProperties>(
    GeoJsonType                                    Type,
    IReadOnlyList<GeoJsonFeature<TProperties>>     Features
);

// ─── Domain-specific properties ───────────────────────────────────────────────

/// <summary>
/// Properties attached to each virtual noise measurement point.
/// The listening cone is the one in use: the point's own values, or the defaults.
/// </summary>
public sealed record PointProperties(
    string          Id,
    string          Name,
    double?         NoiseLevel,         // dB – null when not yet measured
    string?         Category,           // "Low" | "Medium" | "High"
    DateTimeOffset? MeasuredAt,         // null when not yet measured
    bool            Enabled   = true,
    /// <summary>Length of the listening cone (km).</summary>
    double          InfluenceRadiusKm = 5.0,
    /// <summary>Half-angle of the listening cone, from the vertical (degrees).</summary>
    double          ConeHalfAngleDeg  = Noise2Quite.Acoustics.ListeningCone.DefaultHalfAngle_deg,
    /// <summary>False: only the person who asks sees it.</summary>
    bool            IsPublic = true,
    /// <summary>It disappears when the session of its owner ends.</summary>
    bool            IsTemporary = false,
    /// <summary>Height of the ground (m above sea level). Null: not known, that of the airport is used.</summary>
    double?         GroundM = null
)
{
    /// <summary>How it measures. Null: the default settings.</summary>
    public StationSettings? Settings { get; init; }
}

// ─── Raw resource models ──────────────────────────────────────────────────────

/// <summary>Matches the shape of virtual_noise_points_ebci.json.</summary>
public sealed record VirtualNoisePoint(
    string Id,
    string Name,
    double Lat,
    double Lon,
    bool   Enabled,
    /// <summary>
    /// Length of the listening cone (km).
    /// When 0 (omitted in JSON) the service computes it from distance to the airport.
    /// </summary>
    double InfluenceRadiusKm = 0,
    /// <summary>Half-angle of the listening cone, from the vertical (degrees). 0: the default one.</summary>
    double ConeHalfAngleDeg  = 0
)
{
    /// <summary>Height of the ground (m above sea level). Null: not known, that of the airport is used.</summary>
    public double? GroundM { get; init; }

    /// <summary>How it measures, beside its cone.</summary>
    public StationSettings Settings { get; init; } = StationSettings.Default;

    /// <summary>The only person who sees it, null when it is public. Never sent, never received.</summary>
    [System.Text.Json.Serialization.JsonIgnore] public string? OwnerId { get; init; }

    /// <summary>When a temporary point ends (Unix seconds), null when it is kept.</summary>
    [System.Text.Json.Serialization.JsonIgnore] public long? ExpiresUtc { get; init; }

    public bool IsPublic    => OwnerId is null;
    public bool IsTemporary => ExpiresUtc is not null;
}

/// <summary>A point as a person asks for it.</summary>
/// <param name="Id">Of a new public point. A private one receives its own.</param>
/// <param name="IsPublic">Seen by everybody. Private when it is not given.</param>
public sealed record PointRequest(
    string? Id, string? Name, double Lat, double Lon, bool Enabled = true,
    double InfluenceRadiusKm = 0, double ConeHalfAngleDeg = 0, bool IsPublic = false)
{
    /// <summary>How it measures. Null: as before, or the default for a new point.</summary>
    public StationSettings? Settings { get; init; }
}

/// <summary>The points that a person may see, and how many private ones they have and may have.</summary>
public sealed record PointList(IReadOnlyList<VirtualNoisePoint> Points, int PrivateCount, int MaxPrivate);

// ─── Noise history ────────────────────────────────────────────────────────────

/// <summary>Noise at one point during one second.</summary>
public sealed record NoiseObservation(
    /// <summary>When the aircraft were there.</summary>
    DateTime  CapturedAtUtc,
    /// <summary>Energetic sum of the contributions (dB). 0 when no aircraft is heard.</summary>
    double    LpTotal_dB,
    int       AircraftCount,
    IReadOnlyList<AircraftNoiseContribution> Contributions
);

/// <summary>Per-aircraft contribution to one noise observation.</summary>
public sealed record AircraftNoiseContribution(
    string  Icao24,
    string? Callsign,
    double  Lp_dB,
    double  Distance_m
);

/// <summary>Response DTO for GET /api/points/{id}/noise.</summary>
public sealed record PointNoiseResponse(
    string               PointId,
    string               PointName,
    double               InfluenceRadiusKm,
    /// <summary>Noise at the time shown on the map, null when there is no traffic data for it.</summary>
    NoiseObservation?    Latest,
    /// <summary>Seconds recorded for this point in the last 24 h.</summary>
    int                  ObservationCount
);

/// <summary>Response DTO for GET /api/points/{id}/history.</summary>
public sealed record PointNoiseHistoryResponse(
    string                          PointId,
    string                          PointName,
    double                          InfluenceRadiusKm,
    int                             ResolutionSeconds,
    IReadOnlyList<NoiseHistoryStep> Observations,
    /// <summary>Over the whole period asked, not only the last step.</summary>
    NoiseStatistics                 Statistics
);

/// <summary>Noise during one step of the history.</summary>
/// <param name="CapturedAtUtc">Start of the step.</param>
/// <param name="Leq_dB">Energy mean, silent seconds included. Null when no aircraft was heard.</param>
/// <param name="Lmax_dB">Loudest second. Null when no aircraft was heard.</param>
/// <param name="AircraftCount">Largest number of aircraft heard at the same time.</param>
/// <param name="Seconds">Seconds with data in this step.</param>
public sealed record NoiseHistoryStep(
    DateTime CapturedAtUtc, double? Leq_dB, double? Lmax_dB, int AircraftCount, int Seconds);

/// <summary>Aircraft noise at one point over the recorded time.</summary>
/// <param name="Leq_dB">
///   Level of the constant sound that would carry the same energy, silent time included.
///   Null when no aircraft was heard.
/// </param>
/// <param name="Lmax_dB">Loudest second. Null when no aircraft was heard.</param>
/// <param name="EventCount">Periods with aircraft in range; simultaneous aircraft count as one.</param>
/// <param name="RecordedMinutes">Time actually covered by observations.</param>
public sealed record NoiseStatistics(double? Leq_dB, double? Lmax_dB, int EventCount, double RecordedMinutes);

/// <summary>Noise at one point during one second.</summary>
public sealed record PointNoiseLiveItem(
    string   PointId,
    /// <summary>Energetic sum Lp (dB). 0.0 when no aircraft in range.</summary>
    double   LpTotal_dB,
    /// <summary>Number of aircraft that contributed to this value.</summary>
    int      AircraftCount,
    /// <summary>When the aircraft were there.</summary>
    DateTime CapturedAtUtc,
    /// <summary>True when at least one aircraft was in range (LpTotal_dB > 0).</summary>
    bool     HasData,
    /// <summary>What each aircraft adds.</summary>
    IReadOnlyList<AircraftNoiseContribution>? Contributions = null
)
{
    /// <summary>What the level describes, see <see cref="NoiseSeries"/>. The point itself when null.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public string? Series { get; init; }

    /// <summary>What counts as a pass there.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public StationSettings Settings { get; init; } = StationSettings.Default;
}

/// <summary>One aircraft as shown on the map, sent for the step-by-step trace.</summary>
public sealed record VisibleAircraftPosition(
    string  Icao24,
    string? Callsign,
    double  Latitude,
    double  Longitude,
    /// <summary>Barometric altitude (metres MSL). Null → 300 m above ground.</summary>
    double? BaroAltitude,
    /// <summary>True track (degrees, 0 = North). Drives directivity angle.</summary>
    double? TrueTrack,
    /// <summary>Ground speed (m/s). Sets the velocity vector magnitude for directivity.</summary>
    double? Velocity,
    bool    OnGround = false,
    /// <summary>
    /// Vertical rate (m/s). Positive = climbing, negative = descending. Null when unknown.
    /// Used by <see cref="AircraftNoiseModel"/> to build the 3-D velocity vector for
    /// correct directivity angle computation during climbs, descents, and overhead passes.
    /// </summary>
    double? VerticalRate = null,
    /// <summary>On the ground at takeoff power. Added by the server, the map does not send it.</summary>
    bool    TakeoffRoll = false,
    /// <summary>Change of the ground speed (m/s²). Null when unknown: the thrust is then that of a constant speed.</summary>
    double? Acceleration = null
);

// ─── Noise Debug (step-by-step) ───────────────────────────────────────────────

/// <summary>Request body for POST /api/points/noise/debug.</summary>
public sealed record NoiseDebugRequest(
    VisibleAircraftPosition Aircraft,
    string                  PointId
);

/// <summary>
/// Full step-by-step acoustic trace for one aircraft → one VNP pair.
/// Every intermediate value is exposed so the frontend can display it.
/// </summary>
public sealed record NoiseDebugResult(
    // ── Identifiers ──────────────────────────────────────────────────────────
    string  AircraftIcao24,
    string? AircraftCallsign,
    string  PointId,
    string  PointName,

    // ── Aircraft resolution ───────────────────────────────────────────────────
    /// <summary>Callsign prefix tried (e.g. "EZY").</summary>
    string? ResolvedViaPrefix,
    /// <summary>Certified type, or class of aircraft, whose levels are used.</summary>
    string? ResolvedAircraftType,
    /// <summary>True if noise DB lookup succeeded; false = levels of the aircraft's class used.</summary>
    bool    NoiseDbFound,
    /// <summary>Aircraft of Directive (EU) 2015/996 whose tables are used, and the shift when it is only the closest type; null = certified levels.</summary>
    string? DirectiveType,

    // ── Certification data ────────────────────────────────────────────────────
    double? Epndb_TakeOff,
    double? Epndb_Sideline,
    double? Epndb_Approach,
    double? MaxMtow_Tons,

    // ── Phase selection ────────────────────────────────────────────────────────
    string  SelectedPhase,   // "Takeoff" | "Sideline" | "Approach" | "Default"
    string  PhaseReason,

    // ── Lw calibration ────────────────────────────────────────────────────────
    double  Lw_dB,

    // ── Geometry ───────────────────────────────────────────────────────────────
    double  HorizDistance_km,
    double  SlantDistance_m,
    double  SoundDelay_s,         // time the sound took to arrive
    double  EmissionDistance_m,   // from where the aircraft was then; used for the level
    double  AircraftAlt_m,
    double  ReceiverHeight_m,

    // ── Filter ─────────────────────────────────────────────────────────────────
    double  Elevation_deg,        // above the horizon, where the sound arrives from
    double  ConeHalfAngleDeg,
    double  InfluenceRadiusKm,
    bool    PassedInfluenceFilter,

    // ── Propagation components ─────────────────────────────────────────────────
    double  Directivity_dB,
    double  DirectivityAngle_deg,
    double  GeometricSpreading_dB,
    double  AtmosphericAbsorption_dB,
    double  GroundEffect_dB,

    // ── Wind (from METAR) ──────────────────────────────────────────────────────
    double? Temperature_C,
    double? RelativeHumidity_pct,

    // ── Final result ───────────────────────────────────────────────────────────
    double  TotalAttenuation_dB,
    double  Lp_dB,

    // ── Timestamp ─────────────────────────────────────────────────────────────
    DateTime ComputedAtUtc
);


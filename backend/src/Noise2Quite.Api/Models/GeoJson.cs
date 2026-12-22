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
/// <see cref="InfluenceRadiusKm"/> is computed once at startup based on the
/// distance of the point from the reference airport:
///   closer → larger radius (max 5 km), farther → smaller (min 1 km), base 3 km.
/// </summary>
public sealed record PointProperties(
    string          Id,
    string          Name,
    double?         NoiseLevel,         // dB – null when not yet measured
    string?         Category,           // "Low" | "Medium" | "High"
    DateTimeOffset? MeasuredAt,         // null when not yet measured
    bool            Enabled   = true,
    /// <summary>Influence circle radius (km) used for aircraft-noise calculation.</summary>
    double          InfluenceRadiusKm = 3.0
);

// ─── Raw resource models ──────────────────────────────────────────────────────

/// <summary>Matches the shape of virtual_noise_points_ebci.json.</summary>
public sealed record VirtualNoisePoint(
    string Id,
    string Name,
    double Lat,
    double Lon,
    bool   Enabled,
    /// <summary>
    /// Optional explicit influence radius (km).
    /// When 0 (omitted in JSON) the service computes it from distance to the airport.
    /// </summary>
    double InfluenceRadiusKm = 0
);

// ─── Noise history ────────────────────────────────────────────────────────────

/// <summary>
/// One computed noise observation at a virtual noise point.
/// Produced by <see cref="Noise2Quite.Api.Services.VirtualNoiseComputerService"/>
/// and stored in <see cref="Noise2Quite.Api.Services.NoiseHistoryService"/>.
/// </summary>
public sealed record NoiseObservation(
    /// <summary>UTC timestamp of the traffic snapshot that drove this calculation.</summary>
    DateTime  CapturedAtUtc,
    /// <summary>
    /// Energetic sum of all in-range aircraft contributions (dB).
    /// 0.0 when no aircraft were in range (represents silence — never -∞).
    /// </summary>
    double    LpTotal_dB,
    /// <summary>Number of aircraft within the influence radius that contributed.</summary>
    int       AircraftCount,
    /// <summary>Individual per-aircraft contributions (for debugging / detail view).</summary>
    IReadOnlyList<AircraftNoiseContribution> Contributions
)
{
    /// <summary>
    /// Returns <see cref="LpTotal_dB"/> clamped to a finite value.
    /// Guards against any legacy -∞ values stored before the fix was applied.
    /// </summary>
    public double LpTotal_dBSafe =>
        double.IsFinite(LpTotal_dB) ? LpTotal_dB : 0.0;
}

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
    /// <summary>Most recent observation, null when no aircraft has been computed yet.</summary>
    NoiseObservation?    Latest,
    /// <summary>Total observations stored for this point in the last 24 h.</summary>
    int                  ObservationCount
);

/// <summary>Response DTO for GET /api/points/{id}/history.</summary>
public sealed record PointNoiseHistoryResponse(
    string                         PointId,
    string                         PointName,
    double                         InfluenceRadiusKm,
    IReadOnlyList<NoiseObservation> Observations,
    NoiseStatistics                Statistics
);

/// <summary>Aircraft noise at one point over the recorded time.</summary>
/// <param name="Leq_dB">
///   Level of the constant sound that would carry the same energy, silent time included.
///   Null when no aircraft was heard.
/// </param>
/// <param name="Lmax_dB">Loudest second. Null when no aircraft was heard.</param>
/// <param name="EventCount">Periods with aircraft in range; simultaneous aircraft count as one.</param>
/// <param name="RecordedMinutes">Time actually covered by observations.</param>
public sealed record NoiseStatistics(double? Leq_dB, double? Lmax_dB, int EventCount, double RecordedMinutes)
{
    /// <summary>Longest time one observation stands for. A longer gap means no data, not silence.</summary>
    private static readonly TimeSpan MaxHold = TimeSpan.FromSeconds(5);

    /// <summary>Silence that separates two events.</summary>
    private static readonly TimeSpan EventGap = TimeSpan.FromSeconds(30);

    public static NoiseStatistics From(IEnumerable<NoiseObservation> observations)
    {
        // The server and the browsers both add observations: not always in order, nor one per second.
        var list = observations.OrderBy(o => o.CapturedAtUtc).ToList();
        double energy = 0.0, seconds = 0.0;
        double? max = null;
        var events = 0;
        DateTime? lastHeard = null;

        for (var i = 0; i < list.Count; i++)
        {
            var o    = list[i];
            var hold = i + 1 < list.Count ? list[i + 1].CapturedAtUtc - o.CapturedAtUtc : TimeSpan.FromSeconds(1);
            if (hold > MaxHold) hold = TimeSpan.FromSeconds(1);
            seconds += hold.TotalSeconds;

            if (o.AircraftCount == 0) continue;
            energy += Math.Pow(10.0, o.LpTotal_dBSafe / 10.0) * hold.TotalSeconds;
            max     = Math.Max(max ?? double.MinValue, o.LpTotal_dBSafe);
            if (lastHeard is null || o.CapturedAtUtc - lastHeard > EventGap) events++;
            lastHeard = o.CapturedAtUtc;
        }

        return new NoiseStatistics(
            energy > 0.0 && seconds > 0.0 ? 10.0 * Math.Log10(energy / seconds) : null,
            max, events, seconds / 60.0);
    }
}

/// <summary>
/// DTO for GET /api/points/noise/live and POST /api/points/noise/compute.
/// The live endpoint omits per-aircraft contributions (empty list) to keep
/// the payload tiny.  The client-driven compute endpoint always populates
/// <see cref="Contributions"/> so the popup Aircraft tab always shows the
/// aircraft that match the exact positions rendered on screen.
/// </summary>
public sealed record PointNoiseLiveItem(
    string   PointId,
    /// <summary>Energetic sum Lp (dB). 0.0 when no aircraft in range.</summary>
    double   LpTotal_dB,
    /// <summary>Number of aircraft that contributed to this value.</summary>
    int      AircraftCount,
    /// <summary>UTC timestamp of the dead-reckoned calculation.</summary>
    DateTime CapturedAtUtc,
    /// <summary>True when at least one aircraft was in range (LpTotal_dB > 0).</summary>
    bool     HasData,
    /// <summary>
    /// Per-aircraft contributions.  Populated by the client-driven compute
    /// path (POST /api/points/noise/compute) so the popup Aircraft tab is
    /// always consistent with the live gauge.  Empty for the server-side
    /// 1 Hz ticker path (keeps the live-endpoint payload small).
    /// </summary>
    IReadOnlyList<AircraftNoiseContribution>? Contributions = null
);

// ─── Client-driven real-time noise compute ────────────────────────────────────

/// <summary>
/// One aircraft as currently rendered on the frontend map.
/// The client sends exact interpolated positions so the noise model uses
/// the same 3-D geometry the user sees — not a server-side estimate.
/// </summary>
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
    bool    TakeoffRoll = false
);

/// <summary>
/// Request body for POST /api/points/noise/compute.
/// Sent by the Angular client once per second with the exact positions
/// currently rendered on screen (interpolated or dead-reckoned by the frontend).
/// </summary>
public sealed record NoiseComputeRequest(
    /// <summary>
    /// Visible aircraft positions as rendered right now.
    /// In delayed mode: 60 s behind ADS-B, interpolated between two snapshots.
    /// In live mode: dead-reckoned forward from the latest snapshot.
    /// </summary>
    IReadOnlyList<VisibleAircraftPosition> Aircraft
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
    double  AircraftAlt_m,
    double  ReceiverHeight_m,

    // ── Filter ─────────────────────────────────────────────────────────────────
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


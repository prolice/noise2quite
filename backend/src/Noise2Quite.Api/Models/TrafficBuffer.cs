namespace Noise2Quite.Api.Models;

// ─── Buffer DTOs ──────────────────────────────────────────────────────────────

/// <summary>
/// A point-in-time snapshot of aircraft states captured by the background poller.
/// </summary>
public sealed record AircraftSnapshot(
    DateTime                     CapturedAtUtc,
    IReadOnlyList<AircraftState> Aircraft
);

/// <summary>
/// Response DTO for the delayed-traffic endpoint.
/// Includes the original capture time so the client can show "data from X seconds ago".
/// </summary>
public sealed record DelayedTrafficResponse(
    DateTime                     CapturedAtUtc,
    double                       DelaySeconds,
    IReadOnlyList<AircraftState> Aircraft
);

// ─── Smoothed-traffic DTOs ────────────────────────────────────────────────────

/// <summary>
/// A single smoothed-track position sample for one aircraft.
///
/// Positions are derived exclusively from the Gaussian pre-smoothed
/// trajectory stored in <see cref="Noise2Quite.Api.Models.AircraftTrajectory.SmoothedPoints"/>,
/// never from raw ADS-B coordinates.  Aircraft whose smoothed track is missing
/// or too stale are omitted from the response rather than returned with
/// degraded quality.
/// </summary>
/// <param name="Icao24">24-bit Mode-S address (upper-case hex).</param>
/// <param name="Callsign">Flight callsign, or null when not yet known.</param>
/// <param name="Lat">Interpolated WGS-84 latitude (degrees).</param>
/// <param name="Lon">Interpolated WGS-84 longitude (degrees).</param>
/// <param name="Altitude">Barometric altitude (metres MSL), or null.</param>
/// <param name="Heading">True track / heading (0–360°), or null.</param>
/// <param name="GroundSpeed">Ground speed (m/s), or null.</param>
/// <param name="Timestamp">
///   UTC timestamp of the snapshot moment (second-truncated for consistency).
/// </param>
/// <param name="IsDelayed">
///   <c>true</c> for the delayed endpoint (<c>/api/traffic/delayed/smooth</c>);
///   <c>false</c> for the current snapshot (<c>/api/traffic/smooth</c>).
/// </param>
/// <param name="DelaySeconds">
///   Actual number of seconds between <see cref="Timestamp"/> and server UTC now.
///   Always 0 for the non-delayed endpoint.
/// </param>
/// <param name="DataQuality">
///   Informal quality label: <c>"smoothed"</c> when the position was interpolated
///   between two smoothed anchor points; <c>"interpolated"</c> when the track was
///   clamped to the nearest boundary point within the staleness tolerance.
/// </param>
/// <param name="Trail">
///   Optional short trailing polyline (last ~3 minutes at smoothed-track
///   resolution) for immediate polyline rendering without extra per-aircraft
///   calls. Null when the caller did not request trails (<c>?trail=false</c>).
/// </param>
/// <param name="TrackLastPointTimeUtc">
///   UTC timestamp of the newest smoothed-track point used to derive this
///   position.  Frontends compare this against their locally cached value to
///   decide whether a track refresh is needed: if <c>TrackLastPointTimeUtc</c>
///   has advanced, new smoothed points are available and the track should be
///   re-fetched (incrementally via <c>?since=</c>).
/// </param>
/// <param name="TrackRevision">
///   Monotonic backend revision counter at the time this aircraft's track
///   was last rebuilt.  Changes whenever new raw points are ingested and
///   smoothing re-runs.  Frontends cache tracks by (icao24, trackRevision)
///   and only reload when the revision changes.
/// </param>
/// <param name="TrackPointCount">
///   Number of smoothed points currently in the track store for this aircraft.
///   Allows frontends to skip fetching when the count has not grown.
/// </param>
public sealed record TrafficSmoothItem(
    string          Icao24,
    string?         Callsign,
    double          Lat,
    double          Lon,
    double?         Altitude,
    double?         Heading,
    double?         GroundSpeed,
    DateTimeOffset  Timestamp,
    bool            IsDelayed,
    int             DelaySeconds,
    string          DataQuality,
    TrackPoint[]?   Trail,
    DateTimeOffset  TrackLastPointTimeUtc,
    long            TrackRevision,
    int             TrackPointCount
);

/// <summary>
/// A single point in a smoothed trailing polyline attached to
/// <see cref="TrafficSmoothItem.Trail"/>.
/// </summary>
/// <param name="T">UTC timestamp.</param>
/// <param name="Lat">WGS-84 latitude (degrees).</param>
/// <param name="Lon">WGS-84 longitude (degrees).</param>
/// <param name="Altitude">Barometric altitude (metres MSL), or null.</param>
/// <param name="Heading">True track (0–360°), or null.</param>
public sealed record TrackPoint(
    DateTimeOffset T,
    double         Lat,
    double         Lon,
    double?        Altitude,
    double?        Heading
);

/// <summary>
/// Envelope returned by <c>GET /api/traffic/smooth</c> and
/// <c>GET /api/traffic/delayed/smooth</c>.
/// </summary>
/// <param name="SnapshotUtc">UTC moment represented by all <see cref="Aircraft"/> positions.</param>
/// <param name="IsDelayed"><c>true</c> when the snapshot time was offset by a delay window.</param>
/// <param name="DelaySeconds">Configured delay in seconds (0 for <c>/api/traffic/smooth</c>).</param>
/// <param name="AircraftCount">Number of aircraft in <see cref="Aircraft"/>.</param>
/// <param name="Aircraft">Per-aircraft smoothed positions.</param>
public sealed record SmoothedTrafficResponse(
    DateTimeOffset                   SnapshotUtc,
    bool                             IsDelayed,
    int                              DelaySeconds,
    int                              AircraftCount,
    IReadOnlyList<TrafficSmoothItem> Aircraft
);

// ─── Window pipeline DTOs (new deterministic pipeline) ───────────────────────

/// <summary>
/// Request body for <c>POST /api/traffic/window/smooth-cache</c>.
/// Tells the backend how far back from now to place the display freeze line.
/// </summary>
public sealed record WindowSmoothCacheRequest(
    /// <summary>Seconds to subtract from UtcNow to get Tdisplay. Default = 60.</summary>
    int DisplayLagSeconds = 60
);

/// <summary>
/// A single aircraft entry returned by
/// <c>GET /api/traffic/window/view</c>.
/// </summary>
public sealed record WindowViewItem(
    string             Icao24,
    string?            Callsign,
    double             Lat,
    double             Lon,
    double?            Altitude,
    /// <summary>
    /// Bearing from p0 to p1 (the first point after Tdisplay, i.e. > p0.t).
    /// Falls back to the raw heading stored on p0 when p1 is unavailable.
    /// </summary>
    double?            Heading,
    /// <summary>Ground speed (m/s) along the displayed track, or null when unknown.</summary>
    double?            Velocity,
    /// <summary>Vertical rate (m/s, positive = climbing), or null when unknown.</summary>
    double?            VerticalRate,
    bool               OnGround,
    /// <summary>UTC timestamp of p0 — the selected position (≤ Tdisplay).</summary>
    DateTimeOffset     Timestamp,
    string             TierUsed,
    WindowTrailPoint[] Trail,
    /// <summary>UTC timestamp of p0 (alias for Timestamp — explicit for clarity).</summary>
    DateTimeOffset?    SelectedPointUtc,
    /// <summary>UTC timestamp of p1 (first point after p0), or null if unavailable.</summary>
    DateTimeOffset?    NextPointUtc,
    /// <summary>
    /// Look-ahead points strictly after p0, ordered ascending by time.
    /// Covers the 60 s display-lag window so the frontend animation loop can
    /// interpolate smoothly within the series instead of extrapolating.
    /// Empty array when no forward data is available (e.g. aircraft just appeared).
    /// </summary>
    WindowTrailPoint[] ForwardTrail
);

/// <summary>A single trail point in a <see cref="WindowViewItem"/>.</summary>
public sealed record WindowTrailPoint(
    DateTimeOffset T,
    double         Lat,
    double         Lon,
    double?        Alt
);

/// <summary>
/// Response envelope for <c>GET /api/traffic/window/view</c>.
/// </summary>
public sealed record WindowViewResponse(
    DateTimeOffset                DisplayTimeUtc,
    int                           DisplayLagSeconds,
    int                           AircraftCount,
    IReadOnlyList<WindowViewItem> Aircraft,
    DateTimeOffset?               CacheComputedAtUtc,
    /// <summary>Server UTC now at the time of the GET call.</summary>
    DateTimeOffset                ServerNowUtc,
    /// <summary>Number of aircraft in Tier2 smooth cache.</summary>
    int                           SmoothCount,
    /// <summary>UTC of the newest point across all cached aircraft, or null.</summary>
    DateTimeOffset?               SmoothLatestPointUtc,
    /// <summary>Number of aircraft in Tier1 interpolated cache.</summary>
    int                           InterpCount,
    /// <summary>Number of aircraft in raw trajectory store.</summary>
    int                           RawCount,
    /// <summary>Trajectory level shared by the map and every noise figure.</summary>
    PositionTier                  Level
);

/// <summary>Body and response of <c>/api/traffic/level</c>.</summary>
public sealed record TrackLevelDto(PositionTier Level);

/// <summary>
/// Extended stats returned from <c>POST /api/traffic/window/smooth-cache</c>.
/// Includes all pipeline counters needed by the frontend debug window.
/// </summary>
public sealed record WindowSmoothCacheStatsExtended(
    DateTimeOffset ComputedAtUtc,
    DateTimeOffset DisplayTimeUtc,
    int            DisplayLagSeconds,
    int            AircraftCount,
    int            TotalPointCount,
    long           ComputeMs,
    int            Tier1AircraftCount,
    int            Tier1CacheSize,
    /// <summary>Server UTC now at the time of the POST call.</summary>
    DateTimeOffset ServerNowUtc,
    /// <summary>Start of the active recompute window (now − lag).</summary>
    DateTimeOffset WindowStartUtc,
    /// <summary>End of the active recompute window (= ServerNowUtc).</summary>
    DateTimeOffset WindowEndUtc,
    /// <summary>UTC of the last raw OpenSky fetch.</summary>
    DateTimeOffset? RawLastFetchUtc,
    /// <summary>Number of raw aircraft in the last fetch.</summary>
    int             RawAircraftCount,
    /// <summary>Number of aircraft in Tier1 interpolated cache (alias for Tier1AircraftCount).</summary>
    int             InterpCount,
    /// <summary>Number of aircraft in Tier2 smooth cache output.</summary>
    int             SmoothCount,
    /// <summary>UTC of the newest point across all Tier2 smooth cache entries.</summary>
    DateTimeOffset? SmoothLatestPointUtc,
    /// <summary>
    /// Sample diagnostics for 1–3 aircraft: p0/p1 timestamps and tier used.
    /// Useful for confirming the pipeline is producing fresh data.
    /// </summary>
    IReadOnlyList<WindowSmoothCacheSampleDiag> SampleAircraft
);

/// <summary>Per-aircraft sample diagnostic entry inside <see cref="WindowSmoothCacheStatsExtended"/>.</summary>
public sealed record WindowSmoothCacheSampleDiag(
    string         Icao24,
    string?        Callsign,
    string         TierUsed,
    DateTimeOffset SelectedPointUtc,
    DateTimeOffset? NextPointUtc
);



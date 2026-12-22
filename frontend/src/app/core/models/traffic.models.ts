// Mirrors Noise2Quite.Api.Models.AircraftState, TrafficResponse, DelayedTrafficResponse,
// TrafficSmoothItem, TrackPoint, and SmoothedTrafficResponse.

/** A single aircraft state vector as returned by GET /api/traffic */
export interface AircraftState {
  icao24:        string;
  callsign:      string | null;
  originCountry: string | null;
  longitude:     number | null;
  latitude:      number | null;
  baroAltitude:  number | null;  // metres
  velocity:      number | null;  // m/s
  trueTrack:     number | null;  // degrees (heading)
  onGround:      boolean;
  /** Vertical rate (m/s). Positive = climbing, negative = descending. Null when not provided by ADS-B. */
  verticalRate:  number | null;
}

/** Response envelope from GET /api/traffic (live) */
export interface TrafficResponse {
  timestamp: number;            // Unix epoch seconds
  aircraft:  AircraftState[];
}

/** Response envelope from GET /api/traffic/delayed */
export interface DelayedTrafficResponse {
  capturedAtUtc: string;        // ISO 8601 UTC
  delaySeconds:  number;        // actual delay observed (≈ 30 s)
  aircraft:      AircraftState[];
}

// ── Smoothed-traffic DTOs (mirrors SmoothedTrafficResponse / TrafficSmoothItem) ──

/**
 * A single point in the optional trailing polyline attached to TrafficSmoothItem.
 * Mirrors backend TrackPoint.
 */
export interface TrackPoint {
  t:         string;           // ISO 8601 UTC
  lat:       number;
  lon:       number;
  altitude:  number | null;   // metres MSL
  heading:   number | null;   // degrees 0–360
}

/**
 * One aircraft position derived from the Gaussian+Chaikin smoothed track.
 * Mirrors backend TrafficSmoothItem.
 * Coordinates are NEVER raw ADS-B — always smoothed/interpolated.
 */
export interface TrafficSmoothItem {
  icao24:       string;
  callsign:     string | null;
  lat:          number;
  lon:          number;
  altitude:     number | null;   // metres MSL
  heading:      number | null;   // degrees 0–360
  groundSpeed:  number | null;   // m/s
  timestamp:    string;          // ISO 8601 UTC — snapshot moment
  isDelayed:    boolean;
  delaySeconds: number;
  dataQuality:  string;          // "smoothed" | "interpolated"
  trail:        TrackPoint[] | null;
  /**
   * UTC timestamp of the newest smoothed-track point on the backend.
   * Compare against locally cached value: if advanced, new points are available
   * and an incremental track refresh (via ?since=) should be triggered.
   */
  trackLastPointTimeUtc: string;  // ISO 8601 UTC
  /**
   * Monotonic backend revision counter at time of last track rebuild.
   * Cache tracks by (icao24, trackRevision) and reload when it changes.
   */
  trackRevision:    number;
  /**
   * Number of smoothed points currently in the backend track store.
   * Skip fetch if count has not grown and revision has not changed.
   */
  trackPointCount:  number;
}

/**
 * Response envelope from GET /api/traffic/smooth and
 * GET /api/traffic/delayed/smooth.
 * Mirrors backend SmoothedTrafficResponse.
 */
export interface SmoothedTrafficResponse {
  snapshotUtc:    string;                 // ISO 8601 UTC
  isDelayed:      boolean;
  delaySeconds:   number;
  aircraftCount:  number;
  aircraft:       TrafficSmoothItem[];
}

// ── Window pipeline DTOs (new deterministic pipeline) ────────────────────────

/** Request body for POST /api/traffic/window/smooth-cache */
export interface WindowSmoothCacheRequest {
  displayLagSeconds: number;
}

/** Stats returned from POST /api/traffic/window/smooth-cache (extended) */
export interface WindowSmoothCacheStats {
  computedAtUtc:        string;
  displayTimeUtc:       string;
  displayLagSeconds:    number;
  aircraftCount:        number;
  totalPointCount:      number;
  computeMs:            number;
  tier1AircraftCount:   number;
  tier1CacheSize:       number;
  /** Server UTC now at the time of the POST call. */
  serverNowUtc:         string;
  /** Start of the active recompute window (now − lag). */
  windowStartUtc:       string;
  /** End of the active recompute window (= serverNowUtc). */
  windowEndUtc:         string;
  /** UTC of the last raw OpenSky fetch. */
  rawLastFetchUtc:      string | null;
  /** Number of raw aircraft in the last fetch. */
  rawAircraftCount:     number;
  /** Number of aircraft in Tier1 interpolated cache. */
  interpCount:          number;
  /** Number of aircraft in Tier2 smooth cache output. */
  smoothCount:          number;
  /** UTC of the newest point across all Tier2 smooth cache entries. */
  smoothLatestPointUtc: string | null;
  /** Sample diagnostics for 1–3 aircraft. */
  sampleAircraft:       WindowSmoothCacheSampleDiag[];
}

/** Per-aircraft sample diagnostic entry in POST response. */
export interface WindowSmoothCacheSampleDiag {
  icao24:           string;
  callsign:         string | null;
  tierUsed:         string;
  selectedPointUtc: string;
  nextPointUtc:     string | null;
}

/** A single trail point in a WindowViewItem */
export interface WindowTrailPoint {
  t:   string;          // ISO 8601 UTC
  lat: number;
  lon: number;
  alt: number | null;
}

/** A single aircraft entry from GET /api/traffic/window/view */
export interface WindowViewItem {
  icao24:           string;
  callsign:         string | null;
  lat:              number;
  lon:              number;
  altitude:         number | null;
  /** Bearing p0→p1 (or stored heading when p1 unavailable). */
  heading:          number | null;
  /** Ground speed (m/s), null when unknown. */
  velocity:         number | null;
  /** Vertical rate (m/s, positive = climbing), null when unknown. */
  verticalRate:     number | null;
  onGround:         boolean;
  /** UTC timestamp of p0 (the selected position ≤ Tdisplay). */
  timestamp:        string;
  tierUsed:         string;
  trail:            WindowTrailPoint[];
  /** Explicit alias for timestamp. */
  selectedPointUtc: string | null;
  /** UTC of p1 (first point after p0), null if unavailable. */
  nextPointUtc:     string | null;
  /**
   * Look-ahead points strictly after p0, ordered ascending by time.
   * Covers ~[Tdisplay .. serverNow] (up to 80 s at 4 s intervals) so the
   * animation loop always has 60 s of data ahead of the display position.
   * Empty array when the aircraft just appeared and no forward data exists.
   */
  forwardTrail:     WindowTrailPoint[];
}

/**
 * Trajectory level shared by the map and every noise figure, highest first.
 * Smoothing is the reference; each step down removes one treatment.
 */
export type TrackLevel = 'SmoothedInterpolated' | 'Interpolated' | 'Raw';

/** Response envelope from GET /api/traffic/window/view */
export interface WindowViewResponse {
  displayTimeUtc:      string;
  displayLagSeconds:   number;
  aircraftCount:       number;
  aircraft:            WindowViewItem[];
  cacheComputedAtUtc:  string | null;
  /** Server UTC now at time of GET. */
  serverNowUtc:        string;
  /** Number of aircraft in Tier2 smooth cache. */
  smoothCount:         number;
  /** UTC of the newest smooth-cache point. */
  smoothLatestPointUtc: string | null;
  /** Number of aircraft in Tier1 interpolated cache. */
  interpCount:         number;
  /** Number of raw tracked aircraft. */
  rawCount:            number;
  /** Level the server used for these positions. */
  level:               TrackLevel;
}



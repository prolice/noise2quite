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

/** Stats returned from POST /api/traffic/window/smooth-cache */
export interface WindowSmoothCacheStats {
  computedAtUtc:       string;
  displayTimeUtc:      string;
  displayLagSeconds:   number;
  aircraftCount:       number;
  totalPointCount:     number;
  computeMs:           number;
  tier1AircraftCount:  number;
  tier1CacheSize:      number;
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
  icao24:    string;
  callsign:  string | null;
  lat:       number;
  lon:       number;
  altitude:  number | null;
  heading:   number | null;
  timestamp: string;          // ISO 8601 UTC of the chosen position
  tierUsed:  string;          // "Tier1Interpolated" | "RawTrajectory"
  trail:     WindowTrailPoint[];
}

/** Response envelope from GET /api/traffic/window/view */
export interface WindowViewResponse {
  displayTimeUtc:     string;
  displayLagSeconds:  number;
  aircraftCount:      number;
  aircraft:           WindowViewItem[];
  cacheComputedAtUtc: string | null;
}



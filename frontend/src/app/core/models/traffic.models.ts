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

/** A single trail point in a LiveAircraft */
export interface LiveTrackPoint {
  t:   string;          // ISO 8601 UTC
  lat: number;
  lon: number;
  alt: number | null;
  /** Only for samples shown as received; elsewhere they follow from the track. */
  heading?:      number;
  velocity?:     number;
  verticalRate?: number;
  onGround?:     boolean;
}

/** What is moving: the last four are not aircraft. Jet: an aircraft of unknown size. */
export type TrafficKind =
  | 'Jet' | 'QuadJet' | 'WideBody' | 'NarrowBody' | 'RegionalJet' | 'BusinessJet' | 'Fighter'
  | 'QuadPropeller' | 'LargePropeller' | 'TwinPropeller' | 'LightPropeller'
  | 'Helicopter' | 'Glider' | 'Balloon'
  | 'FireVehicle' | 'BirdControl' | 'ServiceVehicle' | 'Beacon';

/** A single aircraft entry from GET /api/live */
export interface LiveAircraft {
  icao24:           string;
  callsign:         string | null;
  kind:             TrafficKind;
  /** ICAO type, such as B738. */
  type?:            string | null;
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
  /** UTC of p0: the last position before Tdisplay, or the first one after it for an aircraft about to appear. */
  timestamp:        string;
  tierUsed:         string;
  trail:            LiveTrackPoint[];
  /** UTC of p1 (first point after p0), null if unavailable. */
  nextPointUtc:     string | null;
  /**
   * Look-ahead points strictly after p0, ordered ascending by time.
   * Covers ~[Tdisplay .. serverNow] (up to 80 s at 4 s intervals) so the
   * animation loop always has data ahead of the display position.
   * Empty array when the aircraft just appeared and no forward data exists.
   */
  forwardTrail:     LiveTrackPoint[];
}

/**
 * Trajectory level shared by the map and every noise figure, highest first.
 * Smoothing is the reference; each step down removes one treatment.
 */
export type TrackLevel = 'SmoothedInterpolated' | 'Interpolated' | 'Raw';

/** Noise of consecutive seconds, by point. */
export interface NoiseTimeline {
  /** Time of the first element of every array; the next ones follow every second. */
  startUtc: string;
  /** False for a second without traffic data: that is not silence. */
  known:    boolean[];
  /** Every enabled point, also those where nothing is heard. */
  points:   PointNoiseTimeline[];
}

export interface PointNoiseTimeline {
  pointId:  string;
  /** Null when no aircraft is heard; empty when none is during the whole timeline. */
  total_dB: (number | null)[];
  aircraft: {
    icao24:     string;
    callsign:   string | null;
    /** Index in the timeline of the first element of both arrays. */
    first:      number;
    lp_dB:      (number | null)[];
    distance_m: (number | null)[];
  }[];
}

/** Response of GET /api/live: computed once per poll, valid until the next one. */
export interface LiveView {
  /** To send back as `since`. */
  version:             number;
  displayTimeUtc:      string;
  displayLagSeconds:   number;
  aircraftCount:       number;
  aircraft:            LiveAircraft[];
  /** Null when there is no traffic data at all. */
  noise:               NoiseTimeline | null;
  /** Every source refuses our requests until then; null while one still answers. */
  rateLimitedUntilUtc: string | null;
  cacheComputedAtUtc:  string | null;
  /** Server UTC now at time of GET. */
  serverNowUtc:        string;
  /** UTC of the newest position shown. */
  smoothLatestPointUtc: string | null;
  /** Number of aircraft in Tier1 interpolated cache. */
  interpCount:         number;
  /** Number of raw tracked aircraft. */
  rawCount:            number;
  /** Level the server used for these positions. */
  level:               TrackLevel;
}



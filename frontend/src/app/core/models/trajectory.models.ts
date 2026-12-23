/**
 * Mirrors the backend PositionTier enum and track response shapes.
 *
 * Three tiers of aircraft position data are available from the backend:
 *
 *   'raw'                 – Original ADS-B samples at ~30 s granularity
 *                           (GET /api/tracks/{icao24})
 *
 *   'interpolated'        – 4-second Catmull-Rom spline on raw valid points
 *                           (GET /api/tracks/{icao24}/interpolated)
 *
 *   'smoothInterpolated'  – 4-second Catmull-Rom spline on Gaussian+Chaikin
 *                           pre-smoothed points; highest physical accuracy,
 *                           preferred for noise computation
 *                           (GET /api/tracks/{icao24}/interpolated/smooth)
 */

// ── Tier enum ────────────────────────────────────────────────────────────────

export type PositionTier =
  | 'Raw'
  | 'Interpolated'
  | 'SmoothedInterpolated';

export type TrackQuality = 'Poor' | 'Improving' | 'Good';

// ── Tier 1 – Raw (30 s) ───────────────────────────────────────────────────────

/** A single raw ADS-B sample as stored by the backend (30 s cadence). */
export interface RawTrajectoryPoint {
  timestampUtc: string;   // ISO 8601 UTC
  lat:          number;
  lon:          number;
  altM:         number | null;
  speedMs:      number | null;
  trackDeg:     number | null;
  onGround:     boolean;
  isOutlier:    boolean;
}

/** Response envelope for GET /api/tracks/{icao24} */
export interface RawTrackResponse {
  icao24:       string;
  firstSeenUtc: string;
  lastSeenUtc:  string;
  tier:         'Raw';
  points:       RawTrajectoryPoint[];
}

// ── Tiers 2 & 3 – Interpolated (4 s) ─────────────────────────────────────────

/** A single 4-second interpolated position returned by the backend. */
export interface InterpolatedTrajectoryPoint {
  timestampUtc: string;           // ISO 8601 UTC
  lat:          number;
  lon:          number;
  altM:         number | null;
  headingDeg:   number | null;
  speedMs?:        number | null;
  verticalRateMs?: number | null;
  onGround?:       boolean;
  quality:      TrackQuality;
  tier:         PositionTier;
}

/** Response envelope for GET /api/tracks/{icao24}/interpolated[/smooth] */
export interface InterpolatedTrackResponse {
  icao24:    string;
  tier:      PositionTier;
  quality:   TrackQuality;
  /**
   * Revision number at which this track was built (only returned by
   * GET .../interpolated/smooth after the backend upgrade).
   * Undefined for Tier-2 responses.
   */
  revision?: number;
  points:    InterpolatedTrajectoryPoint[];
}


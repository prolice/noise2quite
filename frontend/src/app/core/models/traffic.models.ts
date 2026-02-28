// Mirrors Noise2Quite.Api.Models.AircraftState, TrafficResponse and DelayedTrafficResponse.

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


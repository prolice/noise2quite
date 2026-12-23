// GeoJSON RFC 7946 TypeScript models.
// Mirror the backend C# records – extend both in sync as the domain grows.

export type GeometryType = 'Point' | 'LineString' | 'Polygon';
export type GeoJsonObjectType = 'Feature' | 'FeatureCollection';

export interface PointGeometry {
  type: 'Point';
  /** GeoJSON coordinate order: [longitude, latitude, (optional elevation)] */
  coordinates: [number, number] | [number, number, number];
}

export interface GeoJsonFeature<TProperties = Record<string, unknown>> {
  type: 'Feature';
  geometry: PointGeometry;
  properties: TProperties;
}

export interface GeoJsonFeatureCollection<TProperties = Record<string, unknown>> {
  type: 'FeatureCollection';
  features: GeoJsonFeature<TProperties>[];
}

// ─── Domain-specific properties ───────────────────────────────────────────────

export interface PointProperties {
  id: string;
  name: string;
  enabled: boolean;
  /** Noise level in dB – null until a measurement is available */
  noiseLevel: number | null;
  /** "Low" | "Medium" | "High" – null until a measurement is available */
  category: 'Low' | 'Medium' | 'High' | null;
  /** ISO 8601 – null until a measurement is available */
  measuredAt: string | null;
  /** Influence radius (km) computed from distance to reference airport */
  influenceRadiusKm: number;
}

/** Convenience alias for a typed noise-point feature */
export type NoiseMeasurementFeature = GeoJsonFeature<PointProperties>;
export type NoiseMeasurementCollection = GeoJsonFeatureCollection<PointProperties>;

// ─── Noise observation models (from /api/points/{id}/noise and /api/points/noise) ───

export interface AircraftNoiseContribution {
  icao24:     string;
  callsign:   string | null;
  lp_dB:      number;
  distance_m: number;
}

export interface NoiseObservation {
  capturedAtUtc:   string;     // ISO 8601 UTC
  lpTotal_dB:      number;
  aircraftCount:   number;
  contributions:   AircraftNoiseContribution[];
}

export interface PointNoiseResponse {
  pointId:           string;
  pointName:         string;
  influenceRadiusKm: number;
  latest:            NoiseObservation | null;
  observationCount:  number;
}

export interface PointNoiseHistoryResponse {
  pointId:           string;
  pointName:         string;
  influenceRadiusKm: number;
  /** Length of one step, in seconds. */
  resolutionSeconds: number;
  observations:      NoiseHistoryStep[];
  statistics:        NoiseStatistics;
}

/** Noise during one step of the history; steps without data are left out. */
export interface NoiseHistoryStep {
  /** Start of the step. */
  capturedAtUtc: string;
  /** Energy mean and loudest second. Null when no aircraft was heard. */
  leq_dB:        number | null;
  lmax_dB:       number | null;
  aircraftCount: number;
  /** Seconds with data. */
  seconds:       number;
}

/** Aircraft noise over the recorded time, computed by the server. */
export interface NoiseStatistics {
  /** Energy mean, silent time included. Null when no aircraft was heard. */
  leq_dB:          number | null;
  lmax_dB:         number | null;
  eventCount:      number;
  recordedMinutes: number;
}

/** Lightweight DTO from GET /api/points/noise/live — updated every second. */
export interface PointNoiseLiveItem {
  pointId:       string;
  lpTotal_dB:    number;
  aircraftCount: number;
  capturedAtUtc: string;
  /** True when at least one aircraft was in range. */
  hasData:       boolean;
  /**
   * Per-aircraft contributions — populated by POST /api/points/noise/compute
   * (client-driven path). Always present when hasData is true so the popup
   * Aircraft tab is consistent with the live gauge.
   * Absent / empty on the server-side ticker path (GET /live).
   */
  contributions?: AircraftNoiseContribution[];
}

/**
 * Aircraft position as currently rendered on the map — posted to
 * POST /api/points/noise/compute so the backend uses the exact visible geometry.
 */
export interface VisibleAircraftPosition {
  icao24:       string;
  callsign:     string | null;
  latitude:     number;
  longitude:    number;
  baroAltitude: number | null;
  trueTrack:    number | null;
  velocity:     number | null;
  onGround:     boolean;
  /** Vertical rate (m/s). Positive = climbing, negative = descending. */
  verticalRate?: number | null;
}

// ─── Noise Debug ──────────────────────────────────────────────────────────────

export interface NoiseDebugRequest {
  aircraft: VisibleAircraftPosition;
  pointId:  string;
}

/** Full step-by-step noise calculation result for one aircraft → one VNP. */
export interface NoiseDebugResult {
  aircraftIcao24:          string;
  aircraftCallsign:        string | null;
  pointId:                 string;
  pointName:               string;
  resolvedViaPrefix:       string | null;
  resolvedAircraftType:    string | null;
  noiseDbFound:            boolean;
  epndb_TakeOff:           number | null;
  epndb_Sideline:          number | null;
  epndb_Approach:          number | null;
  maxMtow_Tons:            number | null;
  selectedPhase:           string;
  phaseReason:             string;
  lw_dB:                   number;
  horizDistance_km:        number;
  slantDistance_m:         number;
  aircraftAlt_m:           number;
  receiverHeight_m:        number;
  influenceRadiusKm:       number;
  passedInfluenceFilter:   boolean;
  directivity_dB:          number;
  directivityAngle_deg:    number;
  geometricSpreading_dB:   number;
  atmosphericAbsorption_dB:number;
  groundEffect_dB:         number;
  temperature_C:           number | null;
  relativeHumidity_pct:    number | null;
  totalAttenuation_dB:     number;
  lp_dB:                   number;
  computedAtUtc:           string;
}



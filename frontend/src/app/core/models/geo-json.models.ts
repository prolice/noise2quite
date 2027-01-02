// GeoJSON RFC 7946 TypeScript models.
// Mirror the backend C# records – extend both in sync as the domain grows.

import type { StationSettings } from './station.models';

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
  /** Length of the listening cone (km) */
  influenceRadiusKm: number;
  /** Half-angle of the listening cone, from the vertical (degrees) */
  coneHalfAngleDeg: number;
  /** Height of the microphone and the rest. */
  settings?: StationSettings | null;
  /** False: only this user sees it. */
  isPublic?: boolean;
  /** It disappears when this user signs out. */
  isTemporary?: boolean;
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

/** GET /api/points/{id}/indicators: aircraft noise of the last 365 days. */
export interface NoiseIndicators {
  pointId:      string;
  /** Null until day, evening and night have each been recorded, or when no aircraft was heard. */
  lden_dB:      number | null;
  /** Zone of the Walloon noise exposure plan: A' to D', '' outside, null at other airports. */
  zone:         string | null;
  day:          NoisePeriodLevel;
  evening:      NoisePeriodLevel;
  night:        NoisePeriodLevel;
  daysRecorded: number;
  /** Too little of the year is recorded to stand for it. */
  partial:      boolean;
  /** False when a restart of the server erases the history. */
  durable:      boolean;
  /** Aircraft heard in the last 24 hours; `passes` has the latest, newest first. */
  passCount:    number;
  passes:       NoisePass[];
}

export interface NoisePeriodLevel { leq_dB: number | null; hoursRecorded: number; }

export interface NoisePass {
  icao24:          string;
  callsign:        string | null;
  startUtc:        string;
  loudestUtc:      string;
  lmax_dB:         number;
  /** Level of one second that carries the energy of the whole pass. */
  sel_dB:          number;
  distance_m:      number;
  durationSeconds: number;
}

/** One day at the airport, computed the morning after. `recorded`: share of it with traffic data, 0 to 1. */
export interface DayLevel { date: string; lden_dB: number | null; passCount: number; recorded: number }

/** GET /api/history/points/{id}/levels: the last days, up to yesterday. `days` has only those computed. */
export interface PeriodNoise { pointId: string; daysAsked: number; days: DayLevel[]; levels: NoiseIndicators }

/** GET /api/history/points/{id}/noise: one station during a past day. Times are Unix seconds. */
export interface StationNoise {
  pointId:   string;
  pointName: string;
  fromUtc:   number;
  toUtc:     number;
  /** Consecutive seconds with aircraft heard; `first` counts from `fromUtc`. */
  runs:      { first: number; lp_dB: number[] }[];
  /** Without data: not silent. */
  gaps:      { fromUtc: number; toUtc: number }[];
  /** Lden and its parts for this period only, and every aircraft heard, in time order. */
  levels:    NoiseIndicators;
}

/** One night at a station, from 23:00 to 07:00 at the airport. Times are Unix seconds. */
export interface NightNoise {
  pointId:    string;
  /** The day it starts. */
  evening:    string;
  fromUtc:    number;
  toUtc:      number;
  /** Share with traffic data, 0 to 1. */
  recorded:   number;
  leq_dB:     number | null;
  /** `passes` is null when the station only counts louder aircraft. */
  above:      { level_dB: number; passes: number | null; minutes: number }[];
  passes:     NoisePass[];
  /** The longest time without any aircraft counted. */
  calm:       { fromUtc: number; toUtc: number } | null;
  quietHours: number;
  gaps:       { fromUtc: number; toUtc: number }[];
}

/** GET /api/history/points/{id}/night. `nights`: the evenings that can be asked, the last one first. */
export interface StationNights { nights: string[]; night: NightNoise | null; }

/** Noise at one point during one second. */
export interface PointNoiseLiveItem {
  pointId:       string;
  lpTotal_dB:    number;
  aircraftCount: number;
  capturedAtUtc: string;
  /** True when at least one aircraft was in range. */
  hasData:       boolean;
  /** What each aircraft adds. */
  contributions?: AircraftNoiseContribution[];
}

/** Aircraft as shown on the map, sent for the step-by-step noise trace. */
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
  /** Aircraft of the EU directive whose noise tables are used; null = certified levels. */
  directiveType:           string | null;
  epndb_TakeOff:           number | null;
  epndb_Sideline:          number | null;
  epndb_Approach:          number | null;
  maxMtow_Tons:            number | null;
  selectedPhase:           string;
  phaseReason:             string;
  lw_dB:                   number;
  horizDistance_km:        number;
  slantDistance_m:         number;
  soundDelay_s:            number;
  emissionDistance_m:      number;
  aircraftAlt_m:           number;
  receiverHeight_m:        number;
  elevation_deg:           number;
  coneHalfAngleDeg:        number;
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



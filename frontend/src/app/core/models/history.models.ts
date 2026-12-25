import { MetarObservation } from './metar.models';
import { TrafficKind } from './traffic.models';

/** Mirrors HistoryEndpoints.cs. Times are Unix seconds. */
export interface HistoryGap { fromUtc: number; toUtc: number; }

/** A day at the airport. */
export interface HistoryDay {
  date:     string;   // yyyy-MM-dd
  fromUtc:  number;
  toUtc:    number;
  tracks:   number;
  /** Share of the day with traffic data, 0 to 1. */
  recorded: number;
  gaps:     HistoryGap[];
  /** Aircraft seen near the airport, without a track in the source nor enough positions to rebuild one. */
  missing:  number;
  /** Flights rebuilt from fewer positions. Null: saved before this was done. */
  rebuilt?: number | null;
}

export interface HistoryDays {
  airport:    string;
  timezone:   string;
  /** How far back this person can go, and how far with an account. */
  daysBack:   number;
  memberDays: number;
  maxHours:   number;
  days:       HistoryDay[];
}

/** What one flight alone did at one station. */
export interface FlightNoise {
  pointId: string; pointName: string; startUtc: number; loudestUtc: number; endUtc: number;
  lmax_dB: number; sel_dB: number; distance_m: number;
}

export type PassageKind = 'Arrival' | 'Departure' | 'Overflight' | 'Local';

/** Seconds after startUtc, lat, lon, pressureFt, satelliteFt, speedKt, trackDeg, verticalRateFtMin, seaLevelM. */
export type HistoryPoint = [number, number, number, number | null, number | null, number | null, number | null, number | null, number | null];

/** One passage of one aircraft near the airport. */
export interface HistoryTrack {
  id:           string;
  icao24:       string;
  callsign:     string | null;
  aircraftType: string | null;
  registration: string | null;
  traffic:      TrafficKind;
  kind:         PassageKind;
  startUtc:     number;
  endUtc:       number;
  /** Lowest height above the airport (m), near it. */
  minHeightM:   number;
  points:       HistoryPoint[];
  /** Estimated, not recorded: from the stand to the first point, and from the last one to the stand. */
  before:       HistoryPoint[];
  after:        HistoryPoint[];
  /** Seconds after startUtc: on the ground until the first one, and from the second one. Null: not known. */
  takeoffS?:    number | null;
  landingS?:    number | null;
  /** The source has no track of this flight: made from positions 10 to 30 s apart. */
  rebuilt?:     boolean;
}

export interface HistoryTracks {
  airport: string;
  fromUtc: number;
  toUtc:   number;
  gaps:    HistoryGap[];
  /** Weather reports of the period, the oldest first, and the one before it. */
  weather: MetarObservation[];
  tracks:  HistoryTrack[];
}

/** Altitude of a point above sea level (ft), corrected by the server like the live traffic. */
export const altitudeFt = (p: HistoryPoint): number | null => p[8] === null ? null : p[8] / 0.3048;

/** Lowest altitude of a passage (ft). */
export function lowestFt(track: HistoryTrack): number | null {
  const all = track.points.map(altitudeFt).filter((a): a is number => a !== null);
  return all.length ? Math.min(...all) : null;
}

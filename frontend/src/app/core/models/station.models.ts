import { NoiseIndicators } from './geo-json.models';

/** Mirrors StationSettings.cs. */
export interface StationSettings { micHeightM: number; softGroundPercent: number; correctionDb: number; passLevelDb: number; passSeconds: number;
  /** For the aircraft that do not climb. Null: as for the others. */
  softGroundLandingPercent?: number | null;
  /** Chosen by an administrator. Null: worked out from the runways. It changes no level. */
  zone?: StationZone | null;
}
/** Where a station is from the runways: see station-zone.ts. */
export type StationZone = 'BesideRunway' | 'NearAxis' | 'Far' | 'Custom';
export const DEFAULT_SETTINGS: StationSettings = { micHeightM: 4, softGroundPercent: 100, correctionDb: 0, passLevelDb: 45, passSeconds: 1 };
/** What is not as at the other stations, for a report. Empty when nothing is: the server then sends null. */
export function ownSettings(settings?: StationSettings | null): string {
  const d = DEFAULT_SETTINGS, s = settings ?? d;
  return [
    s.micHeightM !== d.micHeightM && `receiver at ${s.micHeightM} m`,
    s.softGroundPercent !== d.softGroundPercent && `${s.softGroundPercent} % soft ground`,
    s.softGroundLandingPercent != null && `${s.softGroundLandingPercent} % soft ground for landings`,
    s.correctionDb !== d.correctionDb && `correction of ${s.correctionDb > 0 ? '+' : '−'}${Math.abs(s.correctionDb)} dB`,
    (s.passLevelDb !== d.passLevelDb || s.passSeconds !== d.passSeconds) && `passes from ${s.passLevelDb} dB(A) and ${s.passSeconds} s`,
  ].filter(Boolean).join(', ');
}
export interface Station {
  id: string; name: string; lat: number; lon: number; enabled: boolean; groundM: number | null;
  influenceRadiusKm: number; coneHalfAngleDeg: number; settings: StationSettings; isTemporary: boolean;
}
export interface PrivateStation { point: Station; owner: string }
/** Everything that says what a station hears. */
export interface Listening { coneHalfAngleDeg: number; influenceRadiusKm: number; settings: StationSettings }
/** One past day with the present settings and with others. */
export interface StationTrial { pointId: string; date: string; now: NoiseIndicators; tried: NoiseIndicators }

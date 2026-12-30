import { ForecastDay, RunwayPlace } from './forecast.models';
import { PassageKind } from './history.models';

/** Mirrors SettingStore.cs: only numbers. */
export type FeatureSettings = Record<string, number>;
export interface SettingKnob { name: string; min: number; max: number; step: number }
export interface FeatureSettingsAnswer { used: FeatureSettings; defaults: FeatureSettings; knobs: SettingKnob[] }

/** Mirrors ForecastTrial.cs. */
export interface TrialShare { name: string; right: number; checks: number }
export interface TrialSide {
  right: number; opposite: number; checks: number; off: number;
  /** What was told (row), what was heard (column): calm, medium, busy. */
  matrix: number[][];
  byBlock: TrialShare[]; byStation: TrialShare[]; byDay: TrialShare[];
  /** Chance of the first runway direction, for each knot from -20 to +20. */
  curve: number[];
  tomorrow: ForecastDay | null;
}
export interface ForecastTrial {
  days: number; before: TrialSide | null; after: TrialSide | null;
  /** Share right when the wind is ignored. */
  usual: number | null;
  runway: RunwayPlace;
  winds: { kt: number; hours: number; first: number; second: number }[];
  stations: { id: string; name: string }[];
}
export interface SweepPoint { value: number; right: number; opposite: number; checks: number }

/** Mirrors the trial of FeatureSettingEndpoints.cs. */
export interface PlaceTrialAircraft {
  id: string; name: string; aircraftType: string | null; kind: PassageKind; distance_m: number; side_m: number; height_m: number;
  lmax_dB: number | null; utc: number;
  /** What the order follows. Null: not heard. */
  weight: number | null;
}
export interface PlaceTrialSide { fromUtc: number; toUtc: number; overhead: number; aircraft: PlaceTrialAircraft[] }
export interface PlaceTrial { before: PlaceTrialSide; after: PlaceTrialSide; timezone: string; day: { kind: PassageKind; side_m: number; height_m: number; before: boolean; after: boolean }[] }

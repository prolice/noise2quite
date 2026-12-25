/** Mirrors MeasureStore.cs: levels measured by the real sound level meters, pushed by collectors. */
export interface MeasureCollector { name: string; firstUtc: string; lastUtc: string; pushes: number; lines: number; accepted: number; duplicates: number; rejected: number; note: string | null }
export interface MeasurePush { utc: string; collector: string; lines: number; accepted: number; duplicates: number; rejected: number; from: number | null; to: number | null; outside?: number }
export interface MeasureDaySummary { date: string; stations: number; count: number; coded: number; coverage: number; complete: boolean }
export interface MeasureLatest { station: number; level: number; at: number }
export interface MeasureOverview {
  airport: string; timezone: string; now: number; keyCreatedUtc: string | null;
  /** The campaign that runs, or the last one. No stop time at all while none was ever given: everything is recorded. */
  campaign: { running: boolean; from: number | null; until: number | null };
  /** Latest first. */
  campaigns: MeasureCampaign[];
  collectors: MeasureCollector[]; log: MeasurePush[];
  store: { days: MeasureDaySummary[]; stations: number[]; latest: MeasureLatest[]; count: number; firstAt: number | null; lastAt: number | null; bytes: number; maxBytes: number };
}
/** Measures are recorded from a second (included) to another (excluded). */
export interface MeasureCampaign { from: number; until: number }
export interface MeasureGap { from: number; seconds: number }
export interface MeasureStationDay {
  station: number; count: number; coded: number; coverage: number;
  leq: number | null; max: number | null; maxAt: number | null; min: number | null;
  l10: number | null; l50: number | null; l90: number | null;
  lday: number | null; levening: number | null; lnight: number | null; lden: number | null; events: number;
  bucketLeq: (number | null)[]; bucketMax: (number | null)[]; bucketMin: (number | null)[]; bucketSeconds: number[];
  gaps: MeasureGap[]; gapCount: number; longestGap: number;
}
export interface MeasureWeather { station: number; wind: (number | null)[]; direction: (number | null)[]; temperature: (number | null)[]; pressure: (number | null)[]; rain: (number | null)[]; humidity: (number | null)[] }
export interface MeasureDay { date: string; start: number; end: number; from: number; until: number; ranges: [number, number][]; bucket: number; histogram: number[]; stations: MeasureStationDay[]; weather: MeasureWeather | null }
export interface MeasureHour { station: number; start: number; levels: (number | null)[] }

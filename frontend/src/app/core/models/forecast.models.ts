/** Mirrors ForecastArchive.cs. Times are Unix seconds, hours those of the airport. */
export type BusyLevel = 'Calm' | 'Medium' | 'Busy';

export interface ForecastBlock {
  hour: number;
  /** Null: no weather forecast covers these hours yet. */
  windFromDeg: number | null; windKt: number | null;
  /** Direction of the runway expected, "24". Null when both are possible. */
  runway: string | null;
}

export interface ForecastCell {
  passes: number | null;
  /** Among them. */
  takeoffs: number | null; landings: number | null;
  level: BusyLevel | null;
  /** What most of them should be. Null: mixed, or not sure. */
  kind: 'departures' | 'arrivals' | null;
  /** Counted afterwards. */
  heard: number | null; heardLevel: BusyLevel | null;
}

export interface ForecastDay {
  date: string;
  /** Computed afterwards, with the weather bulletin of the evening before. */
  rebuilt: boolean;
  /** Length of its blocks: a forecast told before a change of settings keeps the one it had. */
  blockHours: number;
  blocks: ForecastBlock[];
  stations: Record<string, ForecastCell[]>;
}

export interface RunwayPlace { name: string; other: string; bearing: number; lat: number; lon: number }

export interface NoiseForecast {
  airport: string; timezone: string; madeUtc: number; bulletinUtc: number | null;
  blockHours: number; calmBelow: number; busyFrom: number; learnedDays: number;
  /** The main runway: `name` is used towards `bearing`. The place is that of the airport. */
  runway: RunwayPlace;
  stations: { id: string; name: string; lat: number; lon: number }[];
  /** Today and tomorrow. */
  days: ForecastDay[];
  /** The latest first. */
  past: ForecastDay[];
  score: { days: number; checks: number; right: number; opposite: number; fromHour: number } | null;
}

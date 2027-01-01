import type { StationSettings } from './station.models';

/** Mirrors NightConsoleService and NightRuns of the backend. */
export interface NightDay { date: string; saved: boolean; flights: number; recorded: number; missing: number; stations: number; linked: boolean;
  /** Midnight at the airport, then one sign per half hour: 2 a whole METAR, 1 one that lacks a figure, 0 none. */
  fromUtc: number; metar: string;
  /** Flights that the traces lacked and that were rebuilt. Null: saved before this was done. */
  rebuilt?: number | null;
  /** Why its flights are not all saved. NotPublished: the source has no archive yet. The others are on our side. */
  lack?: { kind: 'NotPublished' | 'Failed' | 'NotRead'; lookedUtc: string | null } | null }
export interface NightCell { lden_dB: number | null; passes: number }
export interface NightStation { id: string; name: string; days: (NightCell | null)[] }
export interface NoiseShare { name: string; flights: number; passes: number; energy: number; lmax_dB: number | null }
export interface NoiseHourLink { flights: number; energy: number }
export interface NightLinks { days: number; types: NoiseShare[]; airlines: NoiseShare[]; kinds: NoiseShare[]; hours: NoiseHourLink[] }
export interface NightOverview {
  airport: string; timezone: string; completion: number; days: NightDay[]; stations: NightStation[]; links: NightLinks;
}

export type RunState = 'Running' | 'Done' | 'Failed' | 'Skipped';
export interface RunRequest {
  id: string; askedUtc: string; askedBy: string | null; from: string; to: string; flights: boolean; pointId: string | null; onlyMissing: boolean; airport?: string | null;
  /** Several stations, and days that do not all follow one another. */
  pointIds?: string[] | null; days?: string[] | null;
}
export interface RunStep { kind: 'Flights' | 'Noise' | 'Links'; date: string; state: RunState; count: number; seconds: number; message: string | null; airport?: string | null }
export interface RunLine { utc: string; level: string; text: string }
export interface NightRun {
  id: string; request: RunRequest | null; startUtc: string; endUtc: string | null; seenUtc: string; state: RunState;
  current: string | null; planned: number; steps: RunStep[]; lines: RunLine[] | null;
  /** Version of the agent, and its commit after a "+". Missing before 0.6.1. */
  agent?: string | null;
}
export interface NightRuns {
  nowUtc: string; nextUtc: string; runs: { run: NightRun; cut: boolean }[]; waiting: RunRequest[]; gbSeconds: number; freeGbSeconds: number;
}
export interface NightAsk { from: string; to: string; flights?: boolean; pointIds?: string[] | null; onlyMissing?: boolean; days?: string[] }

/** Mirrors AirportReportService. */
export interface AirportStation { id: string; name: string; lat: number; lon: number; halfAngleDeg: number; lengthKm: number; settings?: StationSettings | null }
export interface AirportReportHead {
  airport: string; name: string; timezone: string; lat: number; lon: number; runways: number[][]; days: string[]; stations: AirportStation[];
}
export interface StationDay { id: string; energy: number[]; seconds: number[]; lmax_dB: number | null; passes: number; above: number[][] }
export interface FlightEvent {
  loudestUtc: string; icao24: string; callsign: string | null; type: string | null; kind: string | null; stationId: string;
  lmax_dB: number; sel_dB: number; distance_m: number; stations: number;
}
export interface AirportReportDay {
  date: string; recorded: number; flights: number; stations: StationDay[]; events: FlightEvent[]; links: Omit<NightLinks, 'days'>;
}

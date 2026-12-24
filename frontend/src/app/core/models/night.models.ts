/** Mirrors NightConsoleService and NightRuns of the backend. */
export interface NightDay { date: string; saved: boolean; flights: number; recorded: number; missing: number; stations: number; linked: boolean }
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
  id: string; askedUtc: string; askedBy: string | null; from: string; to: string; flights: boolean; pointId: string | null; onlyMissing: boolean;
}
export interface RunStep { kind: 'Flights' | 'Noise' | 'Links'; date: string; state: RunState; count: number; seconds: number; message: string | null }
export interface RunLine { utc: string; level: string; text: string }
export interface NightRun {
  id: string; request: RunRequest | null; startUtc: string; endUtc: string | null; seenUtc: string; state: RunState;
  current: string | null; planned: number; steps: RunStep[]; lines: RunLine[] | null;
}
export interface NightRuns {
  nowUtc: string; nextUtc: string; runs: { run: NightRun; cut: boolean }[]; waiting: RunRequest[]; gbSeconds: number; freeGbSeconds: number;
}
export interface NightAsk { from: string; to: string; flights?: boolean; pointId?: string | null; onlyMissing?: boolean }

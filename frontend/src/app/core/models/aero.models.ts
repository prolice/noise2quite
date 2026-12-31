/** What an airport publishes for its pilots, drawn behind the noise: frontend/public/aero/<icao>.json. Not for navigation. */
export type NavaidKind = 'VOR' | 'VORDME' | 'DME' | 'TACAN' | 'VORTAC' | 'NDB' | 'LOC' | 'GP' | 'MARKER';
export interface Navaid { id: string; kind: NavaidKind; name: string; frequency?: string; channel?: string; lat: number; lon: number; runway?: string; note?: string }

export type FixRole = 'waypoint' | 'iaf' | 'if' | 'faf' | 'hold';
export interface Fix { id: string; lat: number; lon: number; role?: FixRole; flyOver?: boolean }

export interface RunwayEnd { id: string; lat: number; lon: number; bearing: number; elevationFt?: number; ils?: string }
/** ends: the thresholds, where aircraft may touch down; pavement: the two ends of the hard surface, when they differ. */
export interface Runway { id: string; lengthM: number; widthM?: number; surface?: string; ends: [RunwayEnd, RunwayEnd]; pavement?: [[number, number], [number, number]] }

export type ProcedureKind = 'SID' | 'STAR' | 'APP';
/** runway '': serves every runway. approximate: its line was drawn from the text of the procedure (heading, turn height), not from published points. */
export interface Procedure { id: string; kind: ProcedureKind; runway: string; via: string[]; path: [number, number][]; note?: string; approximate?: boolean }

export interface Airspace { id: string; name: string; kind: 'CTR' | 'TMA' | 'CTA' | 'other'; airClass: string; lower: string; upper: string; ring: [number, number][] }

export interface AeroSource { id: string; name: string; url: string; licence: string }
export interface AeroData {
  icao: string;
  /** Edition of the aeronautical publication the data were read in. */
  airac: string;
  /** credit: the short name of the source, written on the map. */
  credit?: string; sources: AeroSource[];
  runways: Runway[]; navaids: Navaid[]; fixes: Fix[]; procedures: Procedure[]; airspaces: Airspace[];
}

export type AeroLayer = 'runways' | 'navaids' | 'fixes' | 'sid' | 'star' | 'approach' | 'depCorridors' | 'appCorridors' | 'airspace';
export const AERO_LAYERS: readonly AeroLayer[] = ['runways', 'navaids', 'fixes', 'sid', 'star', 'approach', 'depCorridors', 'appCorridors', 'airspace'];

/** What everybody receives, in a file of the site. */
export type PublicAeroData = Omit<AeroData, 'fixes' | 'procedures'>;
/** What the server sends to the accounts allowed only: the publisher restricts its redistribution. */
export interface AeroRoutes { fixes: Fix[]; procedures: Procedure[]; airac?: string }
export const RESTRICTED_AERO_LAYERS: readonly AeroLayer[] = ['fixes', 'sid', 'star', 'approach', 'depCorridors', 'appCorridors'];

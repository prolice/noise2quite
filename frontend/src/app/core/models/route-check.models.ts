/** Mirrors RouteCheckEndpoints.cs: how the archived flights followed the published routes. Times are Unix seconds. */
export type RouteVerdict = 'Followed' | 'Deviated' | 'NotAssessable' | 'NoRoute';
export type RouteReason = 'rebuilt' | 'no-height' | 'no-route' | 'off-routes' | 'not-in-reach' | 'holes';

/** The settings of the corridors that matter to a reader. */
export interface CorridorSettings {
  halfWidthNm: number; marginNm: number; minSeconds: number; ceilingFt: number; approachNm: number; gapSeconds: number; gapShare: number;
  floorFtPerNm: number; slopeDeg: number; assignNm: number; assignMinShare?: number; sameRouteNm: number; skipNm: number; minPositions: number;
  startHalfWidthNm: number; splay: number; coneDeg: number; coneBaseNm: number;
}

/** The route a flight is taken to have flown: the one whose corridor holds the most of its miles. A deduction, not the clearance. */
export interface RouteAssignment {
  route: string; runway: string;
  /** Mean distance to its axis (NM). */
  offsetNm: number;
  /** 0 to 1: share of the miles flown that are inside its corridor. Missing in a day kept before it was computed. */
  share?: number;
  /** 0 to 1: inside its corridor, and much less inside the next one or much farther from it. */
  confidence: number;
  /** Routes that cannot be told from it on what was recorded. */
  same: string[];
  next: string | null; nextOffsetNm: number | null;
  trackNm: number; positions: number;
}

export interface RouteCandidate { id: string; runway: string; meanOffsetNm: number; positions: number; trackOffsetNm: number; trackPositions: number; trackNm: number; share?: number; }

/** One stay outside the corridor. Side: +1 right or above, −1 left or below. Max and over: NM to the side, ft when vertical. */
/** Where a flight goes through a limit of its corridor. limit: half-width there (NM), or allowed gap to the floor or the slope (ft). exact: false when no position was recorded on the other side. */
export interface RouteCrossing {
  utc: number; lat: number; lon: number; heightFt: number; alongNm: number; limit: number; exact: boolean;
  /** Compass bearing from the route to the flight there: which wall it is. */
  outDeg: number; }
export interface RouteExcursion {
  vertical: boolean; kept: boolean; fromUtc: number; toUtc: number; seconds: number; fromNm: number; toNm: number;
  /** lat, lon, heightFt: where it was the farthest. */
  max: number; over: number; side: number; heightFt: number; lat: number; lon: number;
  /** Missing in a day kept before these were computed. */
  entry?: RouteCrossing; exit?: RouteCrossing | null;
}
/** Where a departure that had gone out to sea came back over land, at an airport by the sea that has a least altitude for it. */
export interface LandReturn {
  /** Unknown: it came back, but no position near the coast tells at which altitude. */
  status: 'Above' | 'Below' | 'Unknown';
  utc: number; lat: number; lon: number;
  /** The altitude compared: that of the flight level, as the crew reads it; else the one above the sea. */
  altitudeFt: number | null; seaLevelFt: number | null; limitFt: number;
  /** Flown over the water before (NM). */
  seaNm: number;
}
export interface RouteGap { fromUtc: number; toUtc: number; fromNm: number; toNm: number; }

export interface RouteCheckFlight {
  id: string; icao24: string; callsign: string | null; aircraftType: string | null; kind: 'Arrival' | 'Departure'; startUtc: number; endUtc: number;
  verdict: RouteVerdict; reason: RouteReason | null; route: string | null; runway: string | null;
  /** Left the assigned route, but stayed inside one that looks the same: not marked. */
  benefitOfDoubt: boolean;
  /** Null: no such rule here, or the flight did not come back over land after going out to sea. */
  landReturn?: LandReturn | null;
  assignment: RouteAssignment | null;
  sampleCount: number; firstHeightFt: number | null; lastHeightFt: number | null;
  /** Positions inside the stretch that is judged. */
  judged: number; meanOffsetNm: number | null; gapShare: number;
  candidates: RouteCandidate[]; excursions: RouteExcursion[]; gaps: RouteGap[];
  /** Along the route (NM), to the side (NM, + right), limit there (NM), outside (1 or 0). Only when asked for. */
  path: [number, number, number, number][] | null;
  /** utc, lat, lon, heightFt, alongNm, offsetNm, limitNm, verticalFt, verticalLimitFt, outside. Only for one flight. */
  positions: (number | null)[][] | null;
  /** Everything recorded in the air: utc, lat, lon, heightFt. Only for one flight. */
  track: number[][] | null;
}

export interface RouteChecks {
  airport: string; timezone: string; fromUtc: number; toUtc: number; settings: CorridorSettings;
  /** Movements that are compared with no route. */
  overflights: number; local: number;
  /** Departures and arrivals of aircraft under 10 t, left out. Null: a day kept before this rule, where they are judged. */
  light: number | null;
  departureRoutes: number; approachRoutes: number;
  /** Least altitude of the departures that come back over land after going out to sea (ft). Null: no such rule at this airport. */
  landReturnFt?: number | null;
  flights: RouteCheckFlight[];
  /** Read as the daily check judged it: when, and whether the routes and the corridor are still those of today. Null: computed for this answer. */
  stored?: { computedAtUtc: number; current: boolean } | null;
}

/** The corridor of a route as it is judged: its axis from the runway outwards, and its outline. Places are [lat, lon]. */
export interface RouteCorridor { id: string; kind: 'SID' | 'APP'; runway: string; lengthNm: number; axis: [number, number][]; ring: [number, number][];
  /** At each place of the axis: the heights above the airport (ft) between which a flight is inside. */
  lowFt: number[]; highFt: number[]; }
export interface RouteCorridors { airport: string; settings: CorridorSettings; corridors: RouteCorridor[]; }

/** One past day in the daily route check. The figures are null when the day is not kept. */
export interface RouteCheckDayState {
  date: string;
  /** Its flights are saved by the agent. */
  saved: boolean;
  /** It is judged, and kept. */
  stored: boolean;
  /** Kept with the routes and the corridor of today. */
  current: boolean;
  computedAtUtc: number | null; by: string | null; millis: number | null;
  flights: number | null; followed: number | null; deviated: number | null; notAssessable: number | null; noRoute: number | null; overflights: number | null; local: number | null; light: number | null;
}
export interface RouteCheckDays {
  airport: string; timezone: string; routesLoaded: boolean; departureRoutes: number; approachRoutes: number; fingerprint: string | null;
  everyMinutes: number; keepDays: number; lastPassUtc: string | null; lastError: string | null; lastNote: string | null; lastStored: number; running: string | null;
  /** The latest first. */
  days: RouteCheckDayState[];
}

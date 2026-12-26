import { CorridorSettings, RouteAssignment, RouteCheckFlight, RouteExcursion, RouteVerdict } from '../../../core/models/route-check.models';

/** Figures and sentences of the Route check console. Nothing here knows a published route: only what the flights did. */

export const VERDICTS: RouteVerdict[] = ['Followed', 'Deviated', 'NotAssessable', 'NoRoute'];
export const VERDICT_NAME: Record<RouteVerdict, string> = { Followed: 'Followed', Deviated: 'Deviation', NotAssessable: 'Not assessable', NoRoute: 'Not compared' };
export const VERDICT_SIGN: Record<RouteVerdict, string> = { Followed: '✓', Deviated: '▲', NotAssessable: '◌', NoRoute: '∅' };

export type Confidence = 'high' | 'medium' | 'low';
export function confidenceOf(value: number): Confidence { return value >= .6 ? 'high' : value >= .3 ? 'medium' : 'low'; }

/** "ABC 1X", or "ABC 1X or DEF 2Y" when what was recorded cannot tell them apart. */
export function routeName(a: Pick<RouteAssignment, 'route' | 'same'> | null, most = 2): string {
  if (!a) return '—';
  const others = a.same.slice(0, most - 1), more = a.same.length - others.length;
  return [a.route, ...others].join(' or ') + (more > 0 ? ` (+${more})` : '');
}

/** Why the assignment has this confidence, in one sentence. */
export function whyAssigned(a: RouteAssignment, s: CorridorSettings): string {
  const base = `Nearest route over the ${a.trackNm.toFixed(1)} NM recorded along it (${a.positions} positions): ${a.offsetNm.toFixed(2)} NM from its axis on average.`;
  const same = a.same.length ? ` ${a.same.length === 1 ? 'One other route follows' : `${a.same.length} other routes follow`} the same line that far (within ${s.sameRouteNm} NM): ${a.same.join(', ')}.` : '';
  const next = a.next ? ` The next different route, ${a.next}, is ${a.nextOffsetNm!.toFixed(2)} NM away on average.` : ' No other route of this kind is within reach.';
  return base + same + next;
}

const side = (e: RouteExcursion) => e.side > 0 ? 'right' : 'left';
const seconds = (s: number) => s >= 90 ? `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s` : `${Math.round(s)} s`;
const feet = (ft: number) => `${Math.round(ft).toLocaleString('en-GB')} ft`;

/** One stay outside, said in words. */
export function excursionText(e: RouteExcursion, f: Pick<RouteCheckFlight, 'kind'>, s: CorridorSettings): string {
  const where = f.kind === 'Departure' ? `${e.fromNm.toFixed(1)} NM after the runway` : `${e.fromNm.toFixed(1)} NM before the threshold`;
  if (!e.vertical)
    return `Left the corridor to the ${side(e)} ${where} and stayed outside for ${seconds(e.seconds)}: up to ${e.max.toFixed(2)} NM from the axis at ${feet(e.heightFt)}, ${e.over.toFixed(2)} NM beyond the limit.`;
  return f.kind === 'Departure'
    ? `Climbed under the floor of ${s.floorFtPerNm} ft per NM from ${where}, for ${seconds(e.seconds)}: up to ${feet(e.max)} under it, ${feet(e.over)} beyond the tolerance.`
    : `${e.side > 0 ? 'Above' : 'Under'} the ${s.slopeDeg}° slope from ${where}, for ${seconds(e.seconds)}: up to ${feet(e.max)} off, ${feet(e.over)} beyond the tolerance.`;
}

/** Why a flight has its verdict: one sentence per fact. */
export function explain(f: RouteCheckFlight, s: CorridorSettings): string[] {
  const stretch = f.kind === 'Departure' ? `from the runway up to ${feet(s.ceilingFt)}` : `on the last ${s.approachNm} NM before the threshold`;
  const kept = f.excursions.filter(e => e.kept), short = f.excursions.length - kept.length;
  const ignored = short ? [`${short} shorter ${short === 1 ? 'stay' : 'stays'} outside (under ${s.minSeconds} s) ${short === 1 ? 'was' : 'were'} not counted.`] : [];
  switch (f.reason) {
    case 'rebuilt': return ['The track was put together from scattered positions: its turns are not its own, so nothing is judged.'];
    case 'no-height': return ['No position in the air has a usable height.'];
    case 'no-route': return [`No ${f.kind === 'Departure' ? 'departure route' : 'approach'} is loaded for this airport.`];
    case 'off-routes': {
      const c = f.candidates[0];
      return [`Flew none of the published ${f.kind === 'Departure' ? 'departure routes' : 'approaches'}: ${c ? `${c.trackOffsetNm.toFixed(1)} NM from the nearest one on average, over ${c.trackPositions} positions` : 'far from all of them'}. Circuits, visual approaches and training flights are in this case.`];
    }
    case 'not-in-reach': return [f.kind === 'Departure'
      ? `Fewer than ${s.minPositions} positions were recorded ${stretch}: the track starts at ${f.firstHeightFt == null ? 'an unknown height' : feet(f.firstHeightFt)} above the runway.`
      : `Fewer than ${s.minPositions} positions were recorded ${stretch}: the track ends at ${f.lastHeightFt == null ? 'an unknown height' : feet(f.lastHeightFt)} above the runway.`];
    case 'holes': return [`${Math.round(f.gapShare * 100)} % of the stretch judged has no position (${f.gaps.length} ${f.gaps.length === 1 ? 'hole' : 'holes'} over ${s.gapSeconds} s), more than the ${Math.round(s.gapShare * 100)} % accepted.`, ...ignored];
  }
  if (f.verdict === 'Deviated') return [...kept.map(e => excursionText(e, f, s)), ...ignored];
  const doubt = f.benefitOfDoubt ? [`It left the corridor of ${f.assignment?.route}, but stayed inside ${f.route}, which cannot be told from it: not marked.`] : [];
  return [`Stayed inside the corridor ${stretch}: ${f.judged} positions, ${(f.meanOffsetNm ?? 0).toFixed(2)} NM from the axis on average.`, ...doubt, ...ignored];
}

/** How far beyond the limit, as a number that orders lateral and vertical stays together: 1 NM counts as 1 000 ft. */
export function severity(f: RouteCheckFlight): number {
  return Math.max(0, ...f.excursions.filter(e => e.kept).map(e => e.vertical ? e.over / 1000 : e.over));
}

export interface Tally { total: number; Followed: number; Deviated: number; NotAssessable: number; NoRoute: number; }
export function tally(flights: RouteCheckFlight[]): Tally {
  const t: Tally = { total: flights.length, Followed: 0, Deviated: 0, NotAssessable: 0, NoRoute: 0 };
  for (const f of flights) t[f.verdict]++;
  return t;
}
/** Share of the flights that could be judged which were followed, 0 to 1. Null when none was judged. */
export function followedShare(t: Tally): number | null { return t.Followed + t.Deviated ? t.Followed / (t.Followed + t.Deviated) : null; }

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b), m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

export interface GroupRow extends Tally { name: string; note: string; offsetNm: number | null; confidence: number | null; }
/** One row per group, the largest first. */
export function groups(flights: RouteCheckFlight[], key: (f: RouteCheckFlight) => string | null, note: (f: RouteCheckFlight) => string = () => ''): GroupRow[] {
  const by = new Map<string, RouteCheckFlight[]>();
  for (const f of flights) { const k = key(f); if (k) by.set(k, [...(by.get(k) ?? []), f]); }
  return [...by].map(([name, list]) => ({
    name, note: note(list[0]), ...tally(list),
    offsetNm: median(list.filter(f => f.meanOffsetNm != null).map(f => f.meanOffsetNm!)),
    confidence: list.some(f => f.assignment) ? list.filter(f => f.assignment).reduce((sum, f) => sum + f.assignment!.confidence, 0) / list.filter(f => f.assignment).length : null,
  })).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}
export const byRoute = (flights: RouteCheckFlight[]) =>
  groups(flights, f => f.assignment ? routeName(f.assignment, 3) : null, f => `${f.kind === 'Departure' ? 'Departure' : 'Approach'} · runway ${f.assignment!.runway || '?'}`);
/** The three letters of the operator in a callsign, when it has them. */
export const operatorOf = (f: RouteCheckFlight) => /^[A-Z]{3}\d/.test(f.callsign?.trim() ?? '') ? f.callsign!.trim().slice(0, 3) : null;

/** Hour of the day at the airport, 0 to 23. */
export function hourAt(utc: number, timezone: string): number {
  return +new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: timezone || 'UTC' }).format(utc * 1000);
}
export function byHour(flights: RouteCheckFlight[], timezone: string): Tally[] {
  return Array.from({ length: 24 }, (_, h) => tally(flights.filter(f => hourAt(f.kind === 'Departure' ? f.startUtc : f.endUtc, timezone) === h)));
}

export interface Bin { from: number; to: number; count: number; }
/** Counts per step; what is beyond the last step goes into it. */
export function bins(values: number[], step: number, count: number): Bin[] {
  const out = Array.from({ length: count }, (_, i) => ({ from: i * step, to: (i + 1) * step, count: 0 }));
  for (const v of values) out[Math.min(count - 1, Math.max(0, Math.floor(v / step)))].count++;
  return out;
}

/** Marks every so often that suit a span: 0, 2, 4… */
export function ticks(from: number, to: number, about = 6): number[] {
  const span = to - from, raw = span / about, power = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map(m => m * power).find(m => m >= raw)!;
  const out: number[] = [];
  for (let v = Math.ceil(from / step) * step; v <= to + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

export function toCsv(flights: RouteCheckFlight[], timezone: string, time: (utc: number, zone: string) => string): string {
  const cell = (v: unknown) => { const t = v == null ? '' : String(v); return /[",;\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const head = ['start_local', 'callsign', 'icao24', 'type', 'kind', 'verdict', 'reason', 'detected_route', 'same_line_as', 'runway', 'confidence', 'route_offset_nm',
    'judged_positions', 'corridor_mean_offset_nm', 'stays_outside', 'longest_s', 'worst_lateral_nm', 'worst_vertical_ft', 'holes_share'];
  const rows = flights.map(f => {
    const kept = f.excursions.filter(e => e.kept);
    return [time(f.startUtc, timezone), f.callsign?.trim(), f.icao24, f.aircraftType, f.kind, f.verdict, f.reason, f.assignment?.route, f.assignment?.same.join(' | '), f.assignment?.runway,
      f.assignment?.confidence, f.assignment?.offsetNm, f.judged, f.meanOffsetNm, kept.length, kept.length ? Math.max(...kept.map(e => e.seconds)) : '',
      Math.max(0, ...kept.filter(e => !e.vertical).map(e => e.max)) || '', Math.max(0, ...kept.filter(e => e.vertical).map(e => e.max)) || '', f.gapShare].map(cell).join(';');
  });
  return [head.join(';'), ...rows].join('\n');
}

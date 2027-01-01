import { CorridorSettings, RouteAssignment, RouteCheckFlight, RouteExcursion, RouteVerdict } from '../../../core/models/route-check.models';
import { locale, tr, figure } from '../../../core/i18n/i18n';

/** Figures and sentences of the Route check console. Nothing here knows a published route: only what the flights did. */

export const VERDICTS: RouteVerdict[] = ['Followed', 'Deviated', 'NotAssessable', 'NoRoute'];
export const VERDICT_NAME: Record<RouteVerdict, string> = { Followed: tr('Followed'), Deviated: tr('Deviation'), NotAssessable: tr('Not assessable'), NoRoute: tr('Not compared') };
export const VERDICT_SIGN: Record<RouteVerdict, string> = { Followed: '✓', Deviated: '▲', NotAssessable: '◌', NoRoute: '∅' };

export type Confidence = 'high' | 'medium' | 'low';
export function confidenceOf(value: number): Confidence { return value >= .6 ? 'high' : value >= .3 ? 'medium' : 'low'; }

/** "ABC 1X", or "ABC 1X or DEF 2Y" when what was recorded cannot tell them apart. */
export function routeName(a: Pick<RouteAssignment, 'route' | 'same'> | null, most = 2): string {
  if (!a) return '—';
  const others = a.same.slice(0, most - 1), more = a.same.length - others.length;
  return [a.route, ...others].join(` ${tr('or')} `) + (more > 0 ? ` (+${more})` : '');
}

/** Why the assignment has this confidence, in one sentence. */
export function whyAssigned(a: RouteAssignment, s: CorridorSettings): string {
  const base = a.share != null ? tr('{0} % of the miles compared are inside its corridor, {1} NM from its axis on average ({2} positions).', Math.round(a.share * 100), figure(a.offsetNm, 2), a.positions)
    : tr('Nearest route over the {0} NM recorded along it ({1} positions): {2} NM from its axis on average.', figure(a.trackNm, 1), a.positions, figure(a.offsetNm, 2));
  const same = a.same.length ? ` ${a.same.length === 1 ? tr('One other route follows the same line that far (within {0} NM): {1}.', s.sameRouteNm, a.same[0]) : tr('{0} other routes follow the same line that far (within {1} NM): {2}.', a.same.length, s.sameRouteNm, a.same.join(', '))}` : '';
  const next = a.next ? ` ${tr('The next different route, {0}, is {1} NM away on average.', a.next, figure(a.nextOffsetNm!, 2))}` : ` ${tr('No other route of this kind is within reach.')}`;
  return base + same + next;
}

const side = (e: RouteExcursion) => e.side > 0 ? tr('right') : tr('left');
const seconds = (s: number) => s >= 90 ? `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s` : `${Math.round(s)} s`;
const feet = (ft: number) => `${Math.round(ft).toLocaleString(locale())} ft`;

/** One stay outside, said in words. */
export function excursionText(e: RouteExcursion, f: Pick<RouteCheckFlight, 'kind'>, s: CorridorSettings): string {
  const where = f.kind === 'Departure' ? tr('{0} NM after the runway', figure(e.fromNm, 1)) : tr('{0} NM before the threshold', figure(e.fromNm, 1));
  if (!e.vertical)
    return tr(e.side > 0 ? 'Left the corridor to the right {0} and stayed outside for {1}: up to {2} NM from the axis at {3}, {4} NM beyond the limit.' : 'Left the corridor to the left {0} and stayed outside for {1}: up to {2} NM from the axis at {3}, {4} NM beyond the limit.', where, seconds(e.seconds), figure(e.max, 2), feet(e.heightFt), figure(e.over, 2));
  return f.kind === 'Departure'
    ? tr('Climbed under the floor of {0} ft per NM from {1}, for {2}: up to {3} under it, {4} beyond the tolerance.', s.floorFtPerNm, where, seconds(e.seconds), feet(e.max), feet(e.over))
    : tr(e.side > 0 ? 'Above the {0}° slope from {1}, for {2}: up to {3} off, {4} beyond the tolerance.' : 'Under the {0}° slope from {1}, for {2}: up to {3} off, {4} beyond the tolerance.', s.slopeDeg, where, seconds(e.seconds), feet(e.max), feet(e.over));
}

/** Why a flight has its verdict: one sentence per fact. */
export function explain(f: RouteCheckFlight, s: CorridorSettings): string[] {
  const stretch = f.kind === 'Departure' ? tr('from the runway up to {0}', feet(s.ceilingFt)) : tr('on the last {0} NM before the threshold', s.approachNm);
  const kept = f.excursions.filter(e => e.kept), short = f.excursions.length - kept.length;
  const ignored = short ? [tr(short === 1 ? '{0} shorter stay outside (under {1} s) was not counted.' : '{0} shorter stays outside (under {1} s) were not counted.', short, s.minSeconds)] : [];
  switch (f.reason) {
    case 'rebuilt': return [tr('The track was put together from scattered positions: its turns are not its own, so nothing is judged.')];
    case 'no-height': return [tr('No position in the air has a usable height.')];
    case 'no-route': return [f.kind === 'Departure' ? tr('No departure route is loaded for this airport.') : tr('No approach is loaded for this airport.')];
    case 'off-routes': {
      const c = f.candidates[0];
      return [tr(f.kind === 'Departure' ? 'Flew none of the published departure routes: {0}. Circuits, visual approaches and training flights are in this case.' : 'Flew none of the published approaches: {0}. Circuits, visual approaches and training flights are in this case.', c?.share != null ? tr('no corridor holds more than {0} % of the miles compared', Math.round(Math.max(...f.candidates.map(x => x.share ?? 0)) * 100)) : c ? tr('{0} NM from the nearest one on average, over {1} positions', figure(c.trackOffsetNm, 1), c.trackPositions) : tr('far from all of them'))];
    }
    case 'not-in-reach': return [f.kind === 'Departure'
      ? tr('Fewer than {0} positions were recorded {1}: the track starts at {2} above the runway.', s.minPositions, stretch, f.firstHeightFt == null ? tr('an unknown height') : feet(f.firstHeightFt))
      : tr('Fewer than {0} positions were recorded {1}: the track ends at {2} above the runway.', s.minPositions, stretch, f.lastHeightFt == null ? tr('an unknown height') : feet(f.lastHeightFt))];
    case 'holes': return [tr(f.gaps.length === 1 ? '{0} % of the stretch judged has no position ({1} hole over {2} s), more than the {3} % accepted.' : '{0} % of the stretch judged has no position ({1} holes over {2} s), more than the {3} % accepted.', Math.round(f.gapShare * 100), f.gaps.length, s.gapSeconds, Math.round(s.gapShare * 100)), ...ignored];
  }
  if (f.verdict === 'Deviated') return [...kept.map(e => excursionText(e, f, s)), ...ignored];
  const doubt = f.benefitOfDoubt ? [tr('It left the corridor of {0}, but stayed inside {1}, which cannot be told from it: not marked.', f.assignment?.route, f.route)] : [];
  return [tr('Stayed inside the corridor {0}: {1} positions, {2} NM from the axis on average.', stretch, f.judged, figure(f.meanOffsetNm ?? 0, 2)), ...doubt, ...ignored];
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
  groups(flights, f => f.assignment ? routeName(f.assignment, 3) : null, f => `${f.kind === 'Departure' ? tr('Departure') : tr('Approach')} · ${tr('runway {0}', f.assignment!.runway || '?')}`);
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

/** @param landReturn The airport has a least altitude for the return over land: its columns are added. */
export function toCsv(flights: RouteCheckFlight[], timezone: string, time: (utc: number, zone: string) => string, landReturn = false): string {
  const cell = (v: unknown) => { const t = v == null ? '' : String(v); return /[",;\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const head = ['start_local', 'callsign', 'icao24', 'type', 'kind', 'verdict', 'reason', 'detected_route', 'same_line_as', 'runway', 'corridor_share', 'confidence', 'route_offset_nm',
    'judged_positions', 'corridor_mean_offset_nm', 'stays_outside', 'longest_s', 'worst_lateral_nm', 'worst_vertical_ft', 'holes_share',
    ...(landReturn ? ['land_return', 'land_return_ft', 'land_return_limit_ft'] : [])];
  const rows = flights.map(f => {
    const kept = f.excursions.filter(e => e.kept);
    return [time(f.startUtc, timezone), f.callsign?.trim(), f.icao24, f.aircraftType, f.kind, f.verdict, f.reason, f.assignment?.route, f.assignment?.same.join(' | '), f.assignment?.runway,
      f.assignment?.share, f.assignment?.confidence, f.assignment?.offsetNm, f.judged, f.meanOffsetNm, kept.length, kept.length ? Math.max(...kept.map(e => e.seconds)) : '',
      Math.max(0, ...kept.filter(e => !e.vertical).map(e => e.max)) || '', Math.max(0, ...kept.filter(e => e.vertical).map(e => e.max)) || '', f.gapShare,
      ...(landReturn ? [f.landReturn?.status, f.landReturn?.altitudeFt, f.landReturn?.limitFt] : [])].map(cell).join(';');
  });
  return [head.join(';'), ...rows].join('\n');
}

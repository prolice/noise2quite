import { HistoryDay } from '../../../core/models/history.models';
import { LandReturn, RouteCheckFlight, RouteChecks } from '../../../core/models/route-check.models';
import { airportTime, fullTime } from '../../map/services/airport-time';
import { median } from './route-check-figures';

/** A day asked for. Null: nothing was recorded, or it could not be read. It is never a day without low returns. */
export interface ReturnDay { date: string; recorded: number; checks: RouteChecks | null }
export type ReturnFlight = RouteCheckFlight & { landReturn: LandReturn };
/** One return, with the day and the hour it is counted in. */
export interface Return { flight: ReturnFlight; back: LandReturn; date: string; hour: number }
export interface Count { above: number; below: number; unknown: number }

export const total = (c: Count) => c.above + c.below + c.unknown;
/** Share that was too low, among the returns whose altitude is known. Null without any. */
export const lowShare = (c: Count): number | null => c.above + c.below ? c.below / (c.above + c.below) : null;

export function count(list: readonly Return[]): Count {
  const of = (status: LandReturn['status']) => list.filter(r => r.back.status === status).length;
  return { above: of('Above'), below: of('Below'), unknown: of('Unknown') };
}

const dayOf = (utc: number, zone: string) => fullTime(utc, zone).slice(0, 10);

/** Each departure belongs to the day it took off: one in the air at midnight is in two days, and counts once. */
export function departuresOf(days: readonly ReturnDay[], zone: string): { date: string; flight: RouteCheckFlight }[] {
  return days.flatMap(d => (d.checks?.flights ?? []).filter(f => f.kind === 'Departure' && dayOf(f.startUtc, zone) === d.date).map(flight => ({ date: d.date, flight })));
}

/** The returns of a period, in the order they happened. */
export function returnsOf(days: readonly ReturnDay[], zone: string): Return[] {
  return departuresOf(days, zone).filter(x => x.flight.landReturn)
    .map(({ date, flight }) => ({ flight: flight as ReturnFlight, back: flight.landReturn!, date, hour: +airportTime(flight.landReturn!.utc, zone).slice(0, 2) }))
    .sort((a, b) => a.back.utc - b.back.utc);
}

/** The low ones, numbered as in the table and on the map. */
export const lowOf = (list: readonly Return[]) => list.filter(r => r.back.status === 'Below').map((r, i) => ({ ...r, number: i + 1 }));

export interface Group extends Count { name: string; lowestFt: number | null }
/** Returns by something, those with the most low ones first. Beyond `most`, the others are added up under `others`. */
export function groupsOf(list: readonly Return[], key: (r: Return) => string, others: string, most = 12): Group[] {
  const by = new Map<string, Return[]>();
  for (const r of list) { const k = key(r), mine = by.get(k); if (mine) mine.push(r); else by.set(k, [r]); }
  const group = (name: string, mine: readonly Return[]): Group => {
    const known = mine.flatMap(r => r.back.altitudeFt ?? []);
    return { name, ...count(mine), lowestFt: known.length ? known.reduce((a, b) => Math.min(a, b)) : null };
  };
  const all = [...by].map(([name, mine]) => ({ mine, g: group(name, mine) })).sort((a, b) => b.g.below - a.g.below || total(b.g) - total(a.g) || a.g.name.localeCompare(b.g.name));
  // One more line rather than a line "others" for a single one.
  return all.length <= most + 1 ? all.map(x => x.g) : [...all.slice(0, most).map(x => x.g), group(others, all.slice(most).flatMap(x => x.mine))];
}

/** Returns by altitude, 1,000 ft by 1,000 ft, without a hole between the lowest and the highest. */
export function bandsOf(list: readonly Return[]): (Count & { fromFt: number })[] {
  const known = list.filter(r => r.back.altitudeFt !== null), band = (r: Return) => Math.floor(r.back.altitudeFt! / 1000);
  if (!known.length) return [];
  const all = known.map(band), low = all.reduce((a, b) => Math.min(a, b)), high = all.reduce((a, b) => Math.max(a, b));
  return Array.from({ length: high - low + 1 }, (_, i) => ({ fromFt: (low + i) * 1000, ...count(known.filter(r => band(r) === low + i)) }));
}

/** How far under the least altitude the low ones were (ft). */
export const shortOf = (r: Return): number => r.back.limitFt - r.back.altitudeFt!;
export const medianShort = (low: readonly Return[]): number | null => median(low.map(shortOf));
export const isNight = (hour: number) => hour >= 23 || hour < 7;

/** The days of a period, the first one first. */
export function daysBetween(days: readonly HistoryDay[], from: string, to: string): HistoryDay[] {
  const [a, b] = from <= to ? [from, to] : [to, from];
  return days.filter(d => d.date >= a && d.date <= b).sort((x, y) => x.date.localeCompare(y.date));
}
/** Every date between the first and the last day, those the site has no flight of included. */
export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let at = Date.parse(`${from}T12:00:00Z`); at <= Date.parse(`${to}T12:00:00Z`); at += 86_400_000) out.push(new Date(at).toISOString().slice(0, 10));
  return out;
}

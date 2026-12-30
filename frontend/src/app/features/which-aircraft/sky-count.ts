import { PlaceDay } from '../../core/models/history.models';
import { airportTime } from '../map/services/airport-time';

/** Heights above the place (m) where a band starts. The count stops at 7,000 ft. */
export const BANDS = [0, 500, 1000, 1500];

export interface SkyCount {
  total: number;
  /** Per day, over the days with all their data only: the others would lower it. Null without any. */
  perDay: number | null;
  arrivals: number; departures: number; others: number;
  /** Between 23:00 and 07:00 at the airport. */
  night: number;
  days:  { date: string; count: number; whole: boolean }[];
  hours: number[];
  bands: number[];
}

/** Adds the days up. Hours are those of the airport. */
export function countSky(days: PlaceDay[], timezone: string): SkyCount {
  const all   = days.flatMap(d => d.overhead);
  const hours = Array<number>(24).fill(0), bands = BANDS.map(() => 0);
  for (const o of all) {
    hours[+airportTime(o.utc, timezone).slice(0, 2)]++;
    bands[Math.max(0, BANDS.filter(from => o.height_m >= from).length - 1)]++;
  }
  const listed = days.map(d => ({ date: d.date, count: d.overhead.length, whole: !d.gaps.length })).sort((a, b) => a.date.localeCompare(b.date));
  const whole  = listed.filter(d => d.whole);
  const kind   = (k: string) => all.filter(o => o.kind === k).length;
  const arrivals = kind('Arrival'), departures = kind('Departure');
  return {
    total: all.length, perDay: whole.length ? whole.reduce((n, d) => n + d.count, 0) / whole.length : null,
    arrivals, departures, others: all.length - arrivals - departures,
    night: hours.reduce((n, c, h) => n + (h >= 23 || h < 7 ? c : 0), 0),
    days: listed, hours, bands,
  };
}

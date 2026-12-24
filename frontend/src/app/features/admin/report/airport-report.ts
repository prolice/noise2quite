import { AirportReportDay, AirportReportHead, AirportStation, FlightEvent, NoiseShare } from '../../../core/models/night.models';
import { airportClock } from '../../map/services/airport-time';
import { Levels, Period, Sum, THRESHOLDS, lg, periodAt } from '../../map/report/noise-report';
import { Dot, Fit, fitOf } from '../nights/night-figures';

export interface StationResult {
  station: AirportStation; levels: Levels; lamax: number | null; passes: number;
  /** Days with its noise, and share of the period with data. */
  days: number; coverage: number;
  /** Of the daily Lden. Null under two days. */
  spread: number | null; low: number | null; high: number | null;
  /** Passes that reach each threshold, all periods together. */
  above: number[];
}
export interface AirportDay { date: string; flights: number; heard: number; mean: number | null; low: number | null; high: number | null; loudest: string | null; recorded: number }

export interface AirportReport {
  head: AirportReportHead; from: string; to: string;
  days: AirportDay[];
  /** From the highest Lden to the lowest. */
  stations: StationResult[];
  /** Lden of each day (columns) at each station (same order as above); null: not computed or not defined. */
  grid: (number | null)[][];
  /** Over the stations: nothing that a standard defines. */
  network: { mean: Levels; median: number | null; low: StationResult | null; high: StationResult | null };
  flights: number; events: FlightEvent[];
  /** Flights that reach each threshold at one station at least. */
  above: Record<Period, number>[];
  types: NoiseShare[]; airlines: NoiseShare[]; kinds: NoiseShare[]; hours: { flights: number; share: number }[];
  dots: Dot[]; fit: Fit | null;
  /** Days of a station that are missing. */
  missing: number;
}

const mean = (values: (number | null)[]): number | null => {
  const known = values.filter((v): v is number => v !== null);
  return known.length ? lg(known.reduce((s, v) => s + 10 ** (v / 10), 0) / known.length) : null;
};
const known = (values: (number | null)[]): number[] => values.filter((v): v is number => v !== null);
const least = (v: number[]) => v.length ? Math.min(...v) : null, most = (v: number[]) => v.length ? Math.max(...v) : null;

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b), m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
/** Experimental standard deviation. */
export function spread(values: number[]): number | null {
  if (values.length < 2) return null;
  const m = values.reduce((s, v) => s + v, 0) / values.length;
  return Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / (values.length - 1));
}

function together(lists: NoiseShare[][]): NoiseShare[] {
  const all = new Map<string, NoiseShare>();
  for (const s of lists.flat()) {
    const a = all.get(s.name);
    all.set(s.name, a ? { name: s.name, flights: a.flights + s.flights, passes: a.passes + s.passes, energy: a.energy + s.energy, lmax_dB: most(known([a.lmax_dB, s.lmax_dB])) } : s);
  }
  return [...all.values()].sort((a, b) => b.energy - a.energy);
}

/** Every station and every day together. The levels follow the formula of the Directive, on the energies of the seconds. */
export function buildAirportReport(head: AirportReportHead, parts: readonly AirportReportDay[]): AirportReport {
  const results = head.stations.map(station => {
    const total = new Sum(), daily: (number | null)[] = [], above = THRESHOLDS.map(() => 0);
    let passes = 0, days = 0, seconds = 0, lamax: number | null = null;
    for (const part of parts) {
      const d = part.stations.find(s => s.id === station.id), day = new Sum();
      if (!d) { daily.push(null); continue; }
      d.energy.forEach((e, hour) => { total.add(periodAt(hour), e, d.seconds[hour]); day.add(periodAt(hour), e, d.seconds[hour]); seconds += d.seconds[hour]; });
      daily.push(day.levels().lden);
      d.above.forEach((counts, i) => above[i] += counts[0] + counts[1] + counts[2]);
      passes += d.passes; days++;
      lamax = most(known([lamax, d.lmax_dB]));
    }
    const values = known(daily);
    return { daily, result: { station, levels: total.levels(), lamax, passes, days, coverage: Math.min(1, seconds / (parts.length * 86_400)), spread: spread(values), low: least(values), high: most(values), above } };
  }).sort((a, b) => (b.result.levels.lden ?? -Infinity) - (a.result.levels.lden ?? -Infinity));
  const stations = results.map(r => r.result), grid = results.map(r => r.daily), heard = stations.filter(s => s.levels.lden !== null);

  const events = parts.flatMap(p => p.events), above = THRESHOLDS.map(() => ({ day: 0, evening: 0, night: 0 }));
  for (const e of events) {
    const period = periodAt(+airportClock(Date.parse(e.loudestUtc) / 1000, head.timezone).slice(0, 2));
    THRESHOLDS.forEach((t, i) => { if (e.lmax_dB >= t) above[i][period]++; });
  }
  const energy = Array.from({ length: 24 }, (_, h) => parts.reduce((s, p) => s + p.links.hours[h].energy, 0)), all = energy.reduce((s, e) => s + e, 0) || 1;
  // A day with fewer stations is not comparable with the others.
  const dots = parts.flatMap((p, i) => {
    const m = grid.every(g => g[i] !== null) ? mean(grid.map(g => g[i])) : null;
    return m === null ? [] : [{ date: p.date, lden: m, passes: p.stations.reduce((s, d) => s + d.passes, 0) }];
  });
  const levels = (pick: (l: Levels) => number | null) => mean(stations.map(s => pick(s.levels)));

  return {
    head, from: parts[0].date, to: parts[parts.length - 1].date, stations, grid,
    days: parts.map((p, i) => {
      const values = grid.map(g => g[i]), high = most(known(values));
      return { date: p.date, flights: p.flights, heard: p.events.length, recorded: p.recorded, mean: mean(values), low: least(known(values)), high,
               loudest: high === null ? null : stations[values.indexOf(high)].station.id };
    }),
    network: { median: median(heard.map(s => s.levels.lden!)), high: heard[0] ?? null, low: heard[heard.length - 1] ?? null,
               mean: { laeq: levels(l => l.laeq), lden: levels(l => l.lden), day: levels(l => l.day), evening: levels(l => l.evening), night: levels(l => l.night) } },
    flights: parts.reduce((s, p) => s + p.flights, 0), events, above,
    types: together(parts.map(p => p.links.types)), airlines: together(parts.map(p => p.links.airlines)), kinds: together(parts.map(p => p.links.kinds)),
    hours: energy.map((e, h) => ({ share: e / all, flights: parts.reduce((s, p) => s + p.links.hours[h].flights, 0) })),
    dots, fit: fitOf(dots), missing: grid.length * parts.length - parts.reduce((s, p) => s + p.stations.length, 0),
  };
}

/** Share of the noise energy of one period of the day. */
export const shareOf = (r: AirportReport, period: Period): number => r.hours.reduce((s, h, i) => periodAt(i) === period ? s + h.share : s, 0);

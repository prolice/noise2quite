import { NoisePass, StationNoise } from '../../../core/models/geo-json.models';
import { OverheadCount } from '../../../core/models/history.models';
import { StationSettings } from '../../../core/models/station.models';
import { airportClock, airportUtc, fullTime } from '../services/airport-time';

export type Period = 'day' | 'evening' | 'night';
export const PERIODS: readonly { key: Period; name: string; hours: string }[] = [
  { key: 'day', name: 'Day', hours: '07:00–19:00' }, { key: 'evening', name: 'Evening', hours: '19:00–23:00' }, { key: 'night', name: 'Night', hours: '23:00–07:00' },
];
export const THRESHOLDS = [60, 65, 70, 75, 80] as const;
/** The server gives past days for a month at most. */
export const MAX_DAYS = 31;

export interface ReportStation { id: string; name: string; lat: number; lon: number; halfAngleDeg: number; lengthKm: number; settings?: StationSettings | null;
  /** An address, not a station: what flew over it that day. */
  overhead?: OverheadCount; }

/** Energy mean levels in dB(A). Null: no aircraft heard, or nothing known. */
export interface Levels { laeq: number | null; lden: number | null; day: number | null; evening: number | null; night: number | null; }

export interface NoiseReport {
  station: ReportStation; airport: string; timezone: string;
  fromUtc: number; toUtc: number;
  /** Seconds with traffic data; seconds with an aircraft heard. */
  knownS: number; heardS: number;
  levels: Levels;
  /** Share of each period with traffic data, 0 to 1; null when the time asked has none of it. */
  coverage: Record<Period, number | null>;
  lamax: number | null;
  passes: NoisePass[];
  days: { date: string; levels: Levels; lamax: number | null; passes: number; known: number }[];
  /** By hour of the day at the airport. */
  hours: { laeq: number | null; passes: number; known: boolean }[];
  above: { threshold: number; day: number; evening: number; night: number }[];
  /** Passes by LAmax, in classes of 5 dB from `from`. */
  classes: { from: number; count: number }[];
  gaps: { fromUtc: number; toUtc: number }[];
}

export const lg = (x: number): number => 10 * Math.log10(x);
export const periodAt = (hour: number): Period => hour >= 7 && hour < 19 ? 'day' : hour >= 19 && hour < 23 ? 'evening' : 'night';

/** Whole local days, the first and last one cut to the time asked: what is asked from the server at once. */
export function requests(fromUtc: number, toUtc: number, timezone: string): { from: number; to: number }[] {
  const found = [];
  for (let from = fromUtc; from < toUtc;) {
    // From noon: a day has 23 or 25 hours twice a year.
    const date = fullTime(from, timezone).slice(0, 10), tomorrow = new Date(Date.parse(`${date}T12:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const to = Math.min(toUtc, airportUtc(tomorrow, '00:00', timezone));
    found.push({ from, to });
    from = to;
  }
  return found;
}

/** An aircraft heard across two requests is one pass. */
export function joinPasses(parts: readonly NoisePass[][]): NoisePass[] {
  const all: NoisePass[] = [], end = (p: NoisePass) => Date.parse(p.startUtc) / 1000 + p.durationSeconds;
  for (const part of parts) for (const p of part) {
    let before = all.length - 1;
    while (before >= 0 && all[before].icao24 !== p.icao24) before--;
    const start  = Date.parse(p.startUtc) / 1000, b = all[before];
    if (!b || part.includes(b) || start - end(b) > 30) { all.push(p); continue; }
    const loudest = p.lmax_dB > b.lmax_dB ? p : b;
    all[before] = { ...loudest, callsign: b.callsign ?? p.callsign, startUtc: b.startUtc, durationSeconds: end(p) - Date.parse(b.startUtc) / 1000,
                    sel_dB: lg(10 ** (b.sel_dB / 10) + 10 ** (p.sel_dB / 10)) };
  }
  return all;
}

export class Sum {
  readonly energy  = { day: 0, evening: 0, night: 0 };
  readonly seconds = { day: 0, evening: 0, night: 0 };
  add(p: Period, energy: number, seconds: number): void { this.energy[p] += energy; this.seconds[p] += seconds; }
  levels(): Levels {
    const mean = (p: Period) => this.seconds[p] ? this.energy[p] / this.seconds[p] : null;
    const [d, e, n] = [mean('day'), mean('evening'), mean('night')], level = (x: number | null) => x ? lg(x) : null;
    const seconds = this.seconds.day + this.seconds.evening + this.seconds.night;
    return {
      day: level(d), evening: level(e), night: level(n), laeq: seconds ? level((this.energy.day + this.energy.evening + this.energy.night) / seconds) : null,
      // The three periods are needed: a missing one is not a silent one.
      lden: d === null || e === null || n === null ? null : level((12 * d + 4 * e * 10 ** 0.5 + 8 * n * 10) / 24),
    };
  }
}

export function buildReport(station: ReportStation, airport: string, timezone: string, parts: readonly StationNoise[]): NoiseReport {
  const total = new Sum(), asked = { day: 0, evening: 0, night: 0 };
  const hours  = Array.from({ length: 24 }, () => ({ energy: 0, seconds: 0, passes: 0 }));
  const passes = joinPasses(parts.map(p => p.levels.passes));
  const hourOf = (utc: number) => +airportClock(utc, timezone).slice(0, 2);
  const loudestAt = (p: NoisePass) => Date.parse(p.loudestUtc) / 1000;
  let heardS = 0, lamax = -Infinity;

  const days = parts.map(part => {
    const sum = new Sum(), length = part.toUtc - part.fromUtc;
    const energy = new Float64Array(length), known = new Uint8Array(length).fill(1);
    for (const g of part.gaps) known.fill(0, Math.max(0, g.fromUtc - part.fromUtc), Math.max(0, g.toUtc - part.fromUtc));
    let top = -Infinity;
    for (const run of part.runs) run.lp_dB.forEach((dB, i) => { energy[run.first + i] = 10 ** (dB / 10); top = Math.max(top, dB); heardS++; });
    // Local time moves by quarters of an hour at least: one hour is asked for every quarter.
    for (let a = 0; a < length;) {
      const utc = part.fromUtc + a, b = Math.min(length, a + 900 - utc % 900), hour = hourOf(utc), period = periodAt(hour);
      let e = 0, s = 0;
      for (let i = a; i < b; i++) if (known[i]) { e += energy[i]; s++; }
      sum.add(period, e, s); total.add(period, e, s);
      hours[hour].energy += e; hours[hour].seconds += s;
      asked[period] += b - a;
      a = b;
    }
    lamax = Math.max(lamax, top);
    const knownS = sum.seconds.day + sum.seconds.evening + sum.seconds.night;
    return { date: fullTime(part.fromUtc, timezone).slice(0, 10), levels: sum.levels(), lamax: Number.isFinite(top) ? top : null, known: knownS / length,
             passes: passes.filter(p => loudestAt(p) >= part.fromUtc && loudestAt(p) < part.toUtc).length };
  });

  const above = THRESHOLDS.map(threshold => ({ threshold, day: 0, evening: 0, night: 0 })), counts = new Map<number, number>();
  for (const p of passes) {
    const hour = hourOf(loudestAt(p));
    hours[hour].passes++;
    for (const a of above) if (p.lmax_dB >= a.threshold) a[periodAt(hour)]++;
    const from = Math.floor(p.lmax_dB / 5) * 5;
    counts.set(from, (counts.get(from) ?? 0) + 1);
  }
  const froms = [...counts.keys()], low = Math.min(...froms), classes = froms.length
    ? Array.from({ length: (Math.max(...froms) - low) / 5 + 1 }, (_, i) => ({ from: low + i * 5, count: counts.get(low + i * 5) ?? 0 })) : [];

  return {
    station, airport, timezone, fromUtc: parts[0].fromUtc, toUtc: parts[parts.length - 1].toUtc,
    knownS: total.seconds.day + total.seconds.evening + total.seconds.night, heardS, levels: total.levels(),
    coverage: { day: share(total, asked, 'day'), evening: share(total, asked, 'evening'), night: share(total, asked, 'night') },
    lamax: Number.isFinite(lamax) ? lamax : null, passes, days,
    hours: hours.map(h => ({ laeq: h.energy > 0 ? lg(h.energy / h.seconds) : null, passes: h.passes, known: h.seconds > 0 })),
    above, classes, gaps: parts.flatMap(p => p.gaps),
  };
}

const share = (total: Sum, asked: Record<Period, number>, p: Period): number | null => asked[p] ? total.seconds[p] / asked[p] : null;

/** Loudest second of each of `columns` equal parts of the period, for the graph. Null: nothing heard. */
export function profile(parts: readonly StationNoise[], columns: number): (number | null)[] {
  const from = parts[0].fromUtc, length = parts[parts.length - 1].toUtc - from, found = new Array<number | null>(columns).fill(null);
  for (const part of parts) for (const run of part.runs) run.lp_dB.forEach((dB, i) => {
    const c = Math.min(columns - 1, Math.floor((part.fromUtc + run.first + i - from) / length * columns));
    if (dB > (found[c] ?? -Infinity)) found[c] = dB;
  });
  return found;
}

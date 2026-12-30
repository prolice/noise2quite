import { NoisePass } from '../../../core/models/geo-json.models';
import { figure } from '../../../core/i18n/i18n';

/** Seconds of a period, one value each; NaN where nothing is known or nothing is heard. */
export type Series = Float32Array;
export interface View { from: number; to: number }

export const MIN_SPAN = 30;
/** A pass counts for the comparison when the meter rises this much above what it hears around it. */
export const CLEAR_DB = 10;
const AROUND = [120, 300] as const;   // the background is read from 2 to 5 minutes before and after
const EDGE = 10;                      // the meter may peak a little outside the zone

export function empty(length: number): Series { return new Float32Array(length).fill(NaN); }

/** The hours of a meter put end to end. `start`: first second of the period; an hour that is missing stays unknown. */
export function fromHours(hours: { start: number; levels: (number | null)[] }[], start: number, length: number): Series {
  const out = empty(length);
  for (const h of hours) h.levels.forEach((v, i) => { const at = h.start + i - start; if (v != null && at >= 0 && at < length) out[at] = v; });
  return out;
}

/** The computed level: only the seconds with an aircraft heard have one. */
export function fromRuns(runs: { first: number; lp_dB: number[] }[], length: number): Series {
  const out = empty(length);
  for (const r of runs) r.lp_dB.forEach((v, i) => { const at = r.first + i; if (at >= 0 && at < length) out[at] = v; });
  return out;
}

/** Lowest and highest value of each column of a drawing; NaN for a column without any. */
export function columns(series: Series, from: number, to: number, count: number): { low: Float32Array; high: Float32Array } {
  const low = empty(count), high = empty(count), per = (to - from) / count;
  for (let c = 0; c < count; c++) {
    const a = Math.max(0, Math.floor(from + c * per)), b = Math.min(series.length, Math.max(a + 1, Math.ceil(from + (c + 1) * per)));
    let lo = Infinity, hi = -Infinity;
    for (let i = a; i < b; i++) { const v = series[i]; if (v === v) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    if (lo <= hi) { low[c] = lo; high[c] = hi; }
  }
  return { low, high };
}

/** Bounds of the level axis for a whole period, on tens of decibels. */
export function axisOf(...all: Series[]): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const s of all) for (let i = 0; i < s.length; i++) { const v = s[i]; if (v === v) { if (v < lo) lo = v; if (v > hi) hi = v; } }
  if (lo > hi) return [30, 90];
  lo = Math.floor(lo / 10) * 10; hi = Math.ceil((hi + 1) / 10) * 10;
  return [lo, Math.max(hi, lo + 30)];
}

/** Keeps a view inside the period, never shorter than MIN_SPAN. */
export function fit(view: View, length: number): View {
  const span = Math.min(length, Math.max(MIN_SPAN, view.to - view.from));
  const from = Math.min(Math.max(0, view.from), length - span);
  return { from, to: from + span };
}
/** Zooms around a second that stays where it is on the screen. factor < 1 zooms in. */
export function zoom(view: View, at: number, factor: number, length: number): View {
  return fit({ from: at - (at - view.from) * factor, to: at + (view.to - at) * factor }, length);
}
export function pan(view: View, seconds: number, length: number): View {
  const span = view.to - view.from, from = Math.min(Math.max(0, view.from + seconds), length - span);
  return { from, to: from + span };
}

const STEPS = [5, 10, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600];
/** Step between the time marks so that about `wanted` of them fit. */
export function timeStep(span: number, wanted = 8): number { return STEPS.find(s => span / s <= wanted) ?? STEPS[STEPS.length - 1]; }

export function leq(series: Series, from: number, to: number): number | null {
  let sum = 0, n = 0;
  for (let i = Math.max(0, from); i < Math.min(series.length, to); i++) { const v = series[i]; if (v === v) { sum += 10 ** (v / 10); n++; } }
  return n ? 10 * Math.log10(sum / n) : null;
}

function peak(series: Series, from: number, to: number): { level: number; at: number } | null {
  let best = -Infinity, at = -1;
  for (let i = Math.max(0, from); i < Math.min(series.length, to); i++) if (series[i] > best) { best = series[i]; at = i; }
  return at < 0 ? null : { level: best, at };
}
function median(values: number[]): number | null {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  return values[values.length >> 1];
}

/**
 * Seconds without a measure in a row, near the maximum, from which the measured maximum is not known: the real
 * one may sit in the hole. Meters lose a second or two now and then; a link that drops loses many in a row.
 */
export const HOLE_S = 4;
/** How far on each side of the two maxima, computed and measured, a hole counts. */
const NEAR_PEAK = 10;

/** Longest run of seconds without a measure that touches `from`…`to`, counted whole even where it goes beyond. */
export function longestHole(series: Series, from: number, to: number): number {
  const missing = (i: number) => i >= 0 && i < series.length && series[i] !== series[i];
  let start = Math.max(0, from), longest = 0, run = 0;
  while (missing(start) && missing(start - 1)) start--;
  for (let i = start; i < series.length && (i <= to || run > 0); i++) {
    run = missing(i) ? run + 1 : 0;
    if (run > longest) longest = run;
  }
  return longest;
}

/** `incomplete`: measured, but with a hole near the maximum, so that the value read is only a floor. */
export type PassState = 'clear' | 'masked' | 'incomplete' | 'unmeasured';
/** One aircraft inside the listening zone of the station. Times in seconds after the start of the period. */
export interface PassRow {
  icao24: string; callsign: string; type: string | null; kind: string | null;
  /** It enters the zone, is loudest (computed), and leaves the zone. */
  enter: number; loudest: number; leave: number;
  distanceM: number; virtualMax: number; virtualSel: number;
  /** When the measure is incomplete, the highest level received: the real maximum is that or more. */
  measuredMax: number | null; measuredAt: number | null; background: number | null;
  /** Longest run of seconds without a measure near the maximum. */
  hole: number;
  /** Computed minus measured. Not given when the measure is incomplete. */
  gap: number | null;
  /** Seconds from the computed peak to the measured one. */
  lag: number | null;
  state: PassState;
}

export function passRow(pass: NoisePass, start: number, measured: Series): PassRow {
  const enter = Math.round(Date.parse(pass.startUtc) / 1000) - start, leave = enter + pass.durationSeconds;
  const loudest = Math.round(Date.parse(pass.loudestUtc) / 1000) - start;
  const top = peak(measured, enter - EDGE, leave + EDGE);
  const around: number[] = [];
  for (const [a, b] of [[enter - AROUND[1], enter - AROUND[0]], [leave + AROUND[0], leave + AROUND[1]]])
    for (let i = Math.max(0, a); i < Math.min(measured.length, b); i++) if (measured[i] === measured[i]) around.push(measured[i]);
  const background = median(around);
  const hole = top ? longestHole(measured, Math.min(loudest, top.at) - NEAR_PEAK, Math.max(loudest, top.at) + NEAR_PEAK) : 0;
  const state: PassState = !top ? 'unmeasured' : hole >= HOLE_S ? 'incomplete'
    : background != null && top.level >= background + CLEAR_DB ? 'clear' : 'masked';
  const whole = top && state !== 'incomplete';
  const tenth = (v: number) => Math.round(v * 10) / 10;
  return {
    icao24: pass.icao24, callsign: pass.callsign?.trim() || pass.icao24, type: null, kind: null,
    enter, loudest, leave, distanceM: pass.distance_m, virtualMax: pass.lmax_dB, virtualSel: pass.sel_dB,
    measuredMax: top ? tenth(top.level) : null, measuredAt: top?.at ?? null, background: background == null ? null : tenth(background),
    hole, gap: whole ? tenth(pass.lmax_dB - top.level) : null, lag: whole ? top.at - loudest : null, state,
  };
}

/** What the passes that stand out of the local noise say together. */
export function summary(rows: PassRow[]): { clear: number; mean: number | null; absolute: number | null; within3: number } {
  const gaps = rows.filter(r => r.state === 'clear').map(r => r.gap!);
  const mean = (v: number[]) => v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length * 10) / 10 : null;
  return { clear: gaps.length, mean: mean(gaps), absolute: mean(gaps.map(Math.abs)), within3: gaps.filter(g => Math.abs(g) <= 3).length };
}

/** The flight of a pass: same aircraft, in the air around that time. */
export function flightOf<T extends { icao24: string; startUtc: number; endUtc: number }>(tracks: T[], icao24: string, utc: number): T | undefined {
  return tracks.find(t => t.icao24 === icao24 && t.startUtc - 600 <= utc && utc <= t.endUtc + 600);
}

export function signed(value: number | null, digits = 1): string {
  return value == null ? '–' : `${value > 0 ? '+' : value < 0 ? '−' : ''}${figure(Math.abs(value), digits)}`;
}
export function lasting(seconds: number): string {
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)} h ${String(Math.floor(seconds % 3600 / 60)).padStart(2, '0')} min`;
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, '0')} s`;
}

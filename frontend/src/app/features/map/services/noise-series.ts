import { NoiseHistoryStep, StationNoise } from '../../../core/models/geo-json.models';

/** An aircraft heard again after this silence (s) is another event, like on the server. */
const EVENT_GAP_S = 30;

/** Levels at one station, in equal steps of `stepS` seconds from `from` (Unix seconds). */
export interface NoiseSeries {
  from:    number;
  stepS:   number;
  /** Loudest second of each step, dB(A). NaN: no aircraft heard, or no data. */
  max:     Float32Array;
  /** Sound energy of each step. */
  energy:  Float64Array;
  /** Seconds with data in each step. The others are unknown, not silent. */
  seconds: Uint8Array;
}

export interface NoiseSummary {
  /** Energy mean over the time with data, silence included. */
  laeq: number | null;
  lamax: number | null;
  events: number;
  /** Events of 70 dB(A) or more: a conversation outside is interrupted. */
  n70: number;
}

export interface Column { x: number; dB: number; }
export interface Window { from: number; to: number; }

export const endOf = (s: NoiseSeries): number => s.from + s.max.length * s.stepS;

/** A past day, second by second. */
export function pastSeries(noise: StationNoise): NoiseSeries {
  const n = noise.toUtc - noise.fromUtc;
  const max = new Float32Array(n).fill(NaN), energy = new Float64Array(n), seconds = new Uint8Array(n).fill(1);
  for (const gap of noise.gaps) seconds.fill(0, Math.max(0, gap.fromUtc - noise.fromUtc), Math.max(0, gap.toUtc - noise.fromUtc));
  for (const run of noise.runs) run.lp_dB.forEach((dB, i) => { max[run.first + i] = dB; energy[run.first + i] = 10 ** (dB / 10); });
  return { from: noise.fromUtc, stepS: 1, max, energy, seconds };
}

/** The last 24 hours of Live: the server keeps steps of 10 seconds. Null without any data. */
export function liveSeries(steps: NoiseHistoryStep[], stepS: number): NoiseSeries | null {
  if (!steps.length) return null;
  const at   = (s: NoiseHistoryStep) => Date.parse(s.capturedAtUtc) / 1000;
  const from = at(steps[0]), n = Math.round((at(steps[steps.length - 1]) - from) / stepS) + 1;
  const max  = new Float32Array(n).fill(NaN), energy = new Float64Array(n), seconds = new Uint8Array(n);
  for (const s of steps) {
    const i = Math.round((at(s) - from) / stepS);
    seconds[i] = s.seconds;
    if (s.lmax_dB === null || s.leq_dB === null) continue;
    max[i]    = s.lmax_dB;
    energy[i] = 10 ** (s.leq_dB / 10) * s.seconds;
  }
  return { from, stepS, max, energy, seconds };
}

const range = (s: NoiseSeries, w: Window): [number, number] => [
  Math.max(0, Math.floor((w.from - s.from) / s.stepS)), Math.min(s.max.length, Math.ceil((w.to - s.from) / s.stepS)),
];

/** What is true of the part shown. */
export function summary(s: NoiseSeries, w: Window): NoiseSummary {
  const [first, end] = range(s, w), silence = EVENT_GAP_S / s.stepS;
  let energy = 0, seconds = 0, lamax = -Infinity, events = 0, n70 = 0, last = -Infinity, loudest = -Infinity;
  for (let i = first; i < end; i++) {
    energy  += s.energy[i];
    seconds += s.seconds[i];
    const dB = s.max[i];
    if (Number.isNaN(dB)) continue;
    if (i - last > silence) { events++; loudest = -Infinity; }
    if (dB >= 70 && loudest < 70) n70++;
    loudest = Math.max(loudest, dB);
    lamax   = Math.max(lamax, dB);
    last    = i;
  }
  return { laeq: energy > 0 ? 10 * Math.log10(energy / seconds) : null, lamax: events ? lamax : null, events, n70 };
}

/**
 * The curve as steps, cut where no aircraft is heard. When a pixel holds several steps, it shows the
 * loudest one: a mean or one step in ten would hide the peaks.
 */
export function stairs(s: NoiseSeries, w: Window, width: number): Column[][] {
  const [first, end] = range(s, w), perSecond = width / (w.to - w.from);
  const group = Math.max(1, Math.ceil(1 / (perSecond * s.stepS)));
  const x     = (i: number) => Math.min(width, Math.max(0, (s.from + i * s.stepS - w.from) * perSecond));
  const parts: Column[][] = [];
  let part: Column[] | null = null;
  // Groups start at fixed times: the columns do not flicker while the graph moves.
  for (let g = Math.floor(first / group) * group; g < end; g += group) {
    let dB = NaN;
    for (let i = Math.max(first, g); i < Math.min(end, g + group); i++) if (!(s.max[i] <= dB) && !Number.isNaN(s.max[i])) dB = s.max[i];
    if (Number.isNaN(dB)) { part = null; continue; }
    if (!part) parts.push(part = []);
    part.push({ x: x(g), dB }, { x: x(g + group), dB });
  }
  return parts;
}

/** Periods without data in the part shown. */
export function unknown(s: NoiseSeries, w: Window): Window[] {
  const [first, end] = range(s, w), found: Window[] = [];
  for (let i = first; i < end; i++) {
    if (s.seconds[i] > 0) continue;
    const from = i;
    while (i < end && s.seconds[i] === 0) i++;
    found.push({ from: s.from + from * s.stepS, to: s.from + i * s.stepS });
  }
  return found;
}

/** Keeps a window inside the series, no shorter than 30 steps. */
export function inside(s: NoiseSeries, from: number, to: number): Window {
  const end = endOf(s), length = Math.min(end - s.from, Math.max(30 * s.stepS, to - from)), middle = (from + to) / 2;
  const start = Math.min(end - length, Math.max(s.from, middle - length / 2));
  return { from: start, to: start + length };
}

const TICKS_S = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10_800, 21_600];

/** Round times at the airport, at least `minPx` apart. `offsetS`: seconds of the local time at `w.from` minus `w.from`. */
export function ticks(w: Window, width: number, offsetS: number, minPx = 62): number[] {
  const step = TICKS_S.find(t => t * width / (w.to - w.from) >= minPx) ?? 21_600;
  const found: number[] = [];
  for (let t = Math.ceil((w.from + offsetS) / step) * step - offsetS; t <= w.to; t += step) found.push(t);
  return found;
}

export const DIAL_BIN_S = 300;

/** Loudest second of every five minutes, with its time of day in seconds. `known`: some data. */
export function dialBins(s: NoiseSeries, timeOfDay: (utc: number) => number): { from: number; second: number; dB: number | null; known: boolean }[] {
  const bins = [];
  for (let from = Math.floor(s.from / DIAL_BIN_S) * DIAL_BIN_S; from < endOf(s); from += DIAL_BIN_S) {
    const [first, end] = range(s, { from, to: from + DIAL_BIN_S });
    let dB = NaN, known = false;
    for (let i = first; i < end; i++) {
      if (s.seconds[i] > 0) known = true;
      if (!Number.isNaN(s.max[i]) && !(s.max[i] <= dB)) dB = s.max[i];
    }
    bins.push({ from, second: timeOfDay(from), dB: Number.isNaN(dB) ? null : dB, known });
  }
  return bins;
}

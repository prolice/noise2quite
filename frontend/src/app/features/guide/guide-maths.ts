import { levelAt } from '../docs/sound';

/**
 * The figures behind the drawings of the guide. Simple on purpose: good to understand, not to know the level at a place.
 */

// ── Annoyance and sleep: Directive (EU) 2020/367, annex III, from the WHO guidelines of 2018 ──────────────────────
const within = (x: number) => Math.max(0, Math.min(100, x));
/** People highly annoyed by aircraft noise, out of 100, at this Lden. */
export const annoyedByAircraft = (lden: number): number => within(-50.9693 + 1.0168 * lden + 0.0072 * lden * lden);
/** The same for road traffic. */
export const annoyedByRoad = (lden: number): number => within(78.927 - 3.1162 * lden + 0.0342 * lden * lden);
/** People whose sleep is highly disturbed by aircraft noise, out of 100, at this Lnight. */
export const sleepDisturbed = (lnight: number): number => within(16.7885 - 0.9293 * lnight + 0.0198 * lnight * lnight);

/** Zones of the noise exposure plan of the Walloon airports, by Lden: where each one starts. */
export const ZONES = [{ id: 'A′', from: 70 }, { id: 'B′', from: 66 }, { id: 'C′', from: 61 }, { id: 'D′', from: 56 }] as const;
export const zoneOf = (lden: number): string | null => ZONES.find(z => lden >= z.from)?.id ?? null;
/** What the WHO recommends staying under for aircraft noise: Lden and Lnight. */
export const WHO = { lden: 45, lnight: 40 } as const;

// ── One pass straight overhead, at a constant height and speed ────────────────────────────────────────────────────
export interface Pass { height: number; speed: number; max: number }
/** A departing Boeing 737-800 of the European table, straight overhead. */
export const passAt = (height: number, speed = 80): Pass => ({ height, speed, max: levelAt(height, 'departure') });
/** Level heard `t` seconds from the loudest moment: only the distance changes. */
export const levelOfPass = (p: Pass, t: number): number => p.max - 20 * Math.log10(Math.hypot(p.height, p.speed * t) / p.height);
/** All the sound energy of the pass, as if it lasted one second (SEL). */
export const selOfPass = (p: Pass): number => p.max + 10 * Math.log10(Math.PI * p.height / p.speed);
/** Seconds spent at or above a level. */
export function secondsAbove(p: Pass, level: number): number {
  if (level >= p.max) return 0;
  return 2 * p.height * Math.sqrt(10 ** ((p.max - level) / 10) - 1) / p.speed;
}
/** Average level over a time in which `count` passes of this energy are heard, and nothing else. */
export const leqOf = (sel: number, count: number, seconds: number): number | null => count > 0 ? sel + 10 * Math.log10(count / seconds) : null;

// ── The wind and the runway ───────────────────────────────────────────────────────────────────────────────────────
/** Wind met head-on by an aircraft on this heading: negative from behind. Directions in degrees, the wind as where it comes from. */
export const headwind = (windFrom: number, speed: number, heading: number): number => speed * Math.cos((windFrom - heading) * Math.PI / 180);
/** The end of the runway used with this wind: aircraft take off and land into the wind. */
export function runwayFor<T extends { bearing: number }>(ends: readonly T[], windFrom: number): T {
  return ends.reduce((best, end) => headwind(windFrom, 1, end.bearing) > headwind(windFrom, 1, best.bearing) ? end : best);
}
/** Metres between the altitude an altimeter set on the standard pressure says and the real one: about 8 m for each hectopascal. */
export const pressureShift = (qnh: number): number => (qnh - 1013.25) * 8.23;

// ── A departure that turns, and what is left of it with one position now and then ─────────────────────────────────
export const TURN = { speed: 110, radius: 2650, straight: 4000 } as const;
const QUARTER = Math.PI / 2 * TURN.radius;
export const TURN_SECONDS = (2 * TURN.straight + QUARTER) / TURN.speed;
export interface Fix { t: number; x: number; y: number; vx: number; vy: number }

/** Where the aircraft really is: east, a quarter turn to the left, then north. Metres and seconds. */
export function truth(t: number): Fix {
  const { speed: v, radius: r, straight } = TURN, s = v * t;
  if (s <= straight) return { t, x: s, y: 0, vx: v, vy: 0 };
  if (s <= straight + QUARTER) { const a = (s - straight) / r; return { t, x: straight + r * Math.sin(a), y: r * (1 - Math.cos(a)), vx: v * Math.cos(a), vy: v * Math.sin(a) }; }
  return { t, x: straight + r, y: r + s - straight - QUARTER, vx: 0, vy: v };
}
/** The positions received: one every `every` seconds, the first after `first`. */
export function fixes(every: number, first = 0): Fix[] {
  const out: Fix[] = [];
  for (let t = first; t <= TURN_SECONDS + 1e-9; t += every) out.push(truth(t));
  return out;
}
export type Join = 'dots' | 'lines' | 'curve';
/** Where a reconstruction puts the aircraft: on its last position, on the straight line to the next, or on the curve that leaves and arrives with the speed of each. */
export function rebuilt(list: Fix[], t: number, join: Join): { x: number; y: number } | null {
  const i = list.findIndex(f => f.t > t);
  if (i === 0 || !list.length || (i < 0 && t > list.at(-1)!.t + 1e-9)) return null;
  const a = list[i < 0 ? list.length - 1 : i - 1], b = i < 0 ? a : list[i];
  if (join === 'dots' || a === b) return { x: a.x, y: a.y };
  const T = b.t - a.t, s = (t - a.t) / T;
  if (join === 'lines') return { x: a.x + (b.x - a.x) * s, y: a.y + (b.y - a.y) * s };
  const h = [2 * s ** 3 - 3 * s ** 2 + 1, (s ** 3 - 2 * s ** 2 + s) * T, 3 * s ** 2 - 2 * s ** 3, (s ** 3 - s ** 2) * T];
  return { x: h[0] * a.x + h[1] * a.vx + h[2] * b.x + h[3] * b.vx, y: h[0] * a.y + h[1] * a.vy + h[2] * b.y + h[3] * b.vy };
}
/** Largest distance, in metres, between the aircraft and its reconstruction at the same moment. */
export function worstGap(list: Fix[], join: Join): number {
  let worst = 0;
  for (let t = list[0]?.t ?? 0; list.length && t <= list.at(-1)!.t; t += .5) {
    const at = rebuilt(list, t, join), real = truth(t);
    if (at) worst = Math.max(worst, Math.hypot(at.x - real.x, at.y - real.y));
  }
  return worst;
}

import { HistoryTrack } from '../../../core/models/history.models';
import { flown, stateAt } from '../services/replay.service';
import { Ground } from './ground';
import { LocalFrame } from './local-frame';

/** Lets an aircraft climb without steps: its altitude comes rounded, and seconds apart. */
const ALTITUDE_BLUR_S = 5;
/** Below this height it rolls. */
const ON_GROUND_M = 12;
const G = 9.81;

export interface Attitude { pitch: number; bank: number; climb: number; }

/** Where an aircraft goes, second by second, in metres around the airport. */
export class FlightPath {
  readonly x: number[] = [];
  readonly y: number[] = [];
  /** Above sea level. */
  readonly z: number[] = [];
  /** Seconds after `start`. */
  readonly t: number[] = [];

  /** @param start Unix seconds. */
  constructor(readonly start: number, private readonly ground: Ground) {}

  /** A past flight, whole. It has holes where the record has long ones. */
  static of(track: HistoryTrack, frame: LocalFrame, ground: Ground): FlightPath {
    const points = flown(track), path = new FlightPath(track.startUtc, ground);
    if (!points.length) return path;
    let run = 0;
    for (let s = Math.ceil(points[0][0]); s <= points[points.length - 1][0]; s++) {
      const state = stateAt(track, track.startUtc + s);
      if (!state || (!state.onGround && state.baroAltitude === null)) continue;
      const [x, y] = frame.toLocal(state.lat, state.lon);
      if (path.t.length && s - path.t[path.t.length - 1] > 1) { path.blur(run); run = path.t.length; }
      path.push(s, x, y, state.onGround ? ground.at(x, y) : state.baroAltitude!);
    }
    path.blur(run);
    return path;
  }

  push(t: number, x: number, y: number, z: number): void {
    this.t.push(t); this.x.push(x); this.y.push(y);
    this.z.push(Math.max(z, this.ground.at(x, y)));
  }

  /** For the live traffic: what is older than `from` is forgotten. */
  forget(from: number): void {
    const n = this.t.findIndex(t => t >= from);
    if (n > 0) for (const list of [this.t, this.x, this.y, this.z]) list.splice(0, n);
  }

  get end(): number { return this.start + (this.t[this.t.length - 1] ?? 0); }

  /** Null in a hole of the record, before and after. */
  at(utc: number): [number, number, number] | null {
    const s = utc - this.start, t = this.t;
    if (!t.length || s < t[0] || s > t[t.length - 1]) return null;
    let lo = 0, hi = t.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (t[mid] <= s) lo = mid; else hi = mid - 1; }
    const next = Math.min(lo + 1, t.length - 1), span = t[next] - t[lo], w = span ? (s - t[lo]) / span : 0;
    if (span > 5) return null;
    const mix = (list: number[]) => list[lo] + (list[next] - list[lo]) * w;
    return [mix(this.x), mix(this.y), mix(this.z)];
  }

  /** Deduced from the way it moves: an aircraft does not send how it is tilted. Radians, and m/s for the climb. */
  attitude(utc: number, approach: boolean): Attitude {
    const near = (s: number) => this.at(Math.min(this.end, Math.max(this.start + (this.t[0] ?? 0), utc + s)));
    const here = near(0), [a, b, c, d] = [near(-2), near(2), near(-7), near(7)];
    if (!here || !a || !b) return { pitch: 0, bank: 0, climb: 0 };
    const run = Math.hypot(b[0] - a[0], b[1] - a[1]), climb = (b[2] - a[2]) / 4;
    if (here[2] - this.ground.at(here[0], here[1]) < ON_GROUND_M || run < 20) return { pitch: 0, bank: 0, climb };

    const pitch = Math.atan2(b[2] - a[2], run) + (approach ? 0.04 : 0.05);   // the nose is a little above the path
    if (!c || !d) return { pitch, bank: 0, climb };
    const before = Math.atan2(here[0] - c[0], here[1] - c[1]), after = Math.atan2(d[0] - here[0], d[1] - here[1]);
    const turn = ((after - before + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
    return { pitch, climb, bank: Math.max(-0.5, Math.min(0.5, Math.atan(turn / 7 * (run / 4) / G))) };
  }

  /** Smooths the altitudes from this place to the end: not over a hole. */
  private blur(from: number): void {
    const raw = this.z.slice(from), reach = ALTITUDE_BLUR_S * 3;
    const weights = Array.from({ length: reach + 1 }, (_, i) => Math.exp(-i * i / 2 / ALTITUDE_BLUR_S ** 2));
    for (let i = 0; i < raw.length; i++) {
      const m = Math.min(reach, i, raw.length - 1 - i);   // the same on both sides, or a climb would bend
      let total = 0, sum = 0;
      for (let k = -m; k <= m; k++) { total += raw[i + k] * weights[Math.abs(k)]; sum += weights[Math.abs(k)]; }
      this.z[from + i] = Math.max(total / sum, this.ground.at(this.x[from + i], this.y[from + i]));
    }
  }
}

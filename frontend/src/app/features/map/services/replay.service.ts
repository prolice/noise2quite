import { Injectable, computed, inject, signal } from '@angular/core';
import { bearingDeg, lerp, lerpAngle } from '../../../core/geo/geo';
import { HistoryPoint, HistoryTrack } from '../../../core/models/history.models';
import { AirSpeeds, InterpolatedAircraft, TrailPoint } from './aircraft-interpolation.service';
import { TrackHistoryService } from './track-history.service';

export const SPEEDS = [0.5, 1, 2, 5, 10, 30, 60];
/** Without a position for longer than this, the aircraft is not shown: its place would be invented. */
const MAX_GAP_S = 60;
/** Like the live map. */
const TRAIL_S = 90;
/** The clock and the slider do not need every frame. */
const SHOW_EVERY_MS = 200;
/** A flight starts on a whole second, its first position a little later: go to where it can be seen. */
const AFTER_START_S = 2;
/** A time without any aircraft shorter than this is played, not skipped. */
const SKIP_FROM_S = 3;
const KT_TO_DEG_LAT_S = 0.514444 / 111_195;

/**
 * Plays a recorded period again: the time shown, and where the record places each aircraft then.
 * Everything comes from the flights already loaded, so a jump in time asks nothing of the server.
 */
@Injectable({ providedIn: 'root' })
export class ReplayService {
  private readonly history = inject(TrackHistoryService);

  readonly playing = signal(false);
  /** The whole way of the aircraft shown. */
  readonly fullTracks = signal(false);
  readonly speed   = signal(1);
  /** Time shown (Unix seconds), refreshed a few times per second. */
  readonly shown   = signal(0);
  /** Aircraft on the map at that time. */
  readonly count   = signal(0);
  readonly ready   = computed(() => this.history.range() !== null);

  /** Flights to play, by id: the ones that the tracks showed when the replay was asked. Null: all of them. */
  readonly only    = signal<ReadonlySet<string> | null>(null);
  /** What is played. A choice that keeps none of the flights loaded is one of another day: it is not used. */
  readonly flights = computed(() => {
    const only = this.only(), all = this.history.flights();
    const kept = only ? all.filter(t => only.has(t.id)) : all;
    return kept.length ? kept : all;
  });
  /** Only some of the flights loaded are played. */
  readonly chosen  = computed(() => this.flights().length < this.history.flights().length);
  /** While it plays, a time without any aircraft is skipped. */
  readonly skipEmpty = signal(true);
  /** The last time skipped (Unix seconds), to say so. */
  readonly skipped = signal<{ from: number; to: number } | null>(null);

  /** What to show once the flights are loaded. */
  private asked: { utc: number | null; icao24: string | null; play: boolean } = { utc: null, icao24: null, play: true };
  /** Aircraft whose popup must open as soon as it is on the map. */
  private toSelect: string | null = null;

  /** The time was `utc` when the clock of the browser was `at`. */
  private anchor  = { utc: 0, at: 0 };
  private present = new Map<string, HistoryTrack>();
  private shownAt = 0;

  /** Before opening the replay: start there, with this aircraft selected. */
  ask(utc: number | null, icao24: string | null = null, play = true): void { this.asked = { utc, icao24, play }; }

  /** The flights are there: goes to the time asked, or to the first flight. */
  begin(): void {
    const range = this.history.range();
    if (!range) return;
    const { utc, icao24, play } = this.asked;
    this.ask(null);
    const inside = utc !== null && utc >= range.from && utc < range.to;
    this.seek(inside ? utc : Math.max(range.from, (this.flights()[0]?.startUtc ?? range.from) + AFTER_START_S));
    this.toSelect = icao24;
    if (play) this.play(); else this.pause();
  }

  now(): number {
    const range = this.history.range();
    const utc   = this.playing() ? this.anchor.utc + (performance.now() - this.anchor.at) / 1000 * this.speed() : this.anchor.utc;
    return range ? Math.min(range.to, Math.max(range.from, utc)) : utc;
  }

  play(): void {
    const range = this.history.range();
    if (!range) return;
    this.seek(this.now() >= range.to ? range.from : this.now());   // again from the start
    this.playing.set(true);
  }

  pause(): void {
    this.seek(this.now());
    this.playing.set(false);
  }

  seek(utc: number): void {
    const range = this.history.range();
    this.anchor = { utc: range ? Math.min(range.to, Math.max(range.from, utc)) : utc, at: performance.now() };
    this.shown.set(this.anchor.utc);
  }

  setSpeed(speed: number): void {
    this.seek(this.now());
    this.speed.set(SPEEDS.includes(speed) ? speed : 1);
  }

  /** To the start of the flight before or after. */
  toFlight(direction: -1 | 1): void {
    const now    = this.now();
    const starts = this.flights().map(t => t.startUtc + AFTER_START_S);     // in order
    // A few seconds after a start, "before" means the flight before that one.
    const start  = direction > 0 ? starts.find(s => s > now) : starts.filter(s => s < now - 3 * Math.max(1, this.speed())).at(-1);
    if (start !== undefined) this.seek(start);
  }

  /** The aircraft at the time of this frame. */
  frame(): InterpolatedAircraft[] {
    const utc = this.now();
    if (this.playing() && utc >= (this.history.range()?.to ?? Infinity)) this.pause();

    const states: InterpolatedAircraft[] = [];
    this.present.clear();
    const smooth = this.history.smooth();
    for (const track of this.flights()) {
      const state = stateAt(track, utc);
      if (!state) continue;
      if (smooth) state.trackTier = 'smoothInterpolated';
      // It lands and leaves again soon after: both estimated ends can overlap. What is recorded wins.
      const other = states.findIndex(s => s.icao24 === track.icao24);
      if (other >= 0 && state.estimated) continue;
      if (other >= 0) states[other] = state; else states.push(state);
      this.present.set(track.icao24, track);
    }
    if (!states.length && this.playing() && this.skipEmpty() && this.skip(utc)) return this.frame();
    if (performance.now() - this.shownAt >= SHOW_EVERY_MS) {
      this.shownAt = performance.now();
      if (this.playing()) this.shown.set(utc);
      this.count.set(states.length);
    }
    return states;
  }

  /** Nothing flies: goes to where the next aircraft comes in, or to the end. False when that is now. */
  private skip(utc: number): boolean {
    const range = this.history.range();
    if (!range) return false;
    const next = Math.min(range.to, nextShown(this.flights(), utc) ?? range.to);
    if (next - utc < SKIP_FROM_S) return false;
    this.seek(next);
    this.skipped.set({ from: utc, to: next });
    return true;
  }

  /** Is this aircraft one of those played at this time? The noise of the others is then left out. */
  plays(icao24: string, utc: number): boolean {
    const id = icao24.toLowerCase();
    return this.flights().some(t => {
      if (t.icao24.toLowerCase() !== id) return false;
      const points = flown(t);
      return points.length > 0 && utc >= t.startUtc + points[0][0] - MAX_GAP_S && utc <= t.startUtc + points[points.length - 1][0] + MAX_GAP_S;
    });
  }

  /** The flight that this aircraft is making at the time shown. */
  flightOf(icao24: string): HistoryTrack | undefined { return this.present.get(icao24); }

  /** Its last 90 seconds, up to where it is. They follow the time shown, whatever the speed. */
  trail(state: InterpolatedAircraft): TrailPoint[] {
    const track = this.present.get(state.icao24);
    if (!track) return [];
    const end = this.now() - track.startUtc;
    return [
      ...flown(track).filter(p => p[0] >= end - TRAIL_S && p[0] < end).map(p => ({ lat: p[1], lon: p[2], recordedAtMs: (track.startUtc + p[0]) * 1000 })),
      { lat: state.lat, lon: state.lon, recordedAtMs: (track.startUtc + end) * 1000 },
    ];
  }

  /** True once for the aircraft to select. */
  takeSelection(icao24: string): boolean {
    if (this.toSelect !== icao24) return false;
    this.toSelect = null;
    return true;
  }

  stop(): void {
    this.pause();
    this.present.clear();
    this.toSelect = null;
    this.count.set(0);
    this.only.set(null);
    this.skipped.set(null);
  }
}

const whole = new WeakMap<HistoryTrack, HistoryPoint[]>();
/** The record, and its estimated ends, up to the stands. */
export function flown(track: HistoryTrack): HistoryPoint[] {
  let points = whole.get(track);
  if (!points) whole.set(track, points = [...track.before, ...track.points, ...track.after]);
  return points;
}

/** Where the record places this flight. Null before, after, or in a long gap. */
export function stateAt(track: HistoryTrack, utc: number): InterpolatedAircraft | null {
  const points = flown(track);
  const s      = utc - track.startUtc;
  if (!points.length || s < points[0][0] || s > points[points.length - 1][0]) return null;

  let lo = 0, hi = points.length - 1;                      // the last point at or before this time
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (points[mid][0] <= s) lo = mid; else hi = mid - 1; }
  const a = points[lo], b = points[Math.min(lo + 1, points.length - 1)];
  const span = b[0] - a[0];
  if (span > MAX_GAP_S && s > a[0]) return null;

  const t = span > 0 ? (s - a[0]) / span : 0;
  const [lat, lon] = place(a, b, span, t);
  const next = b === a ? points[Math.max(0, lo - 1)] : a;
  const straight = b === a ? bearingDeg(next[1], next[2], a[1], a[2]) : bearingDeg(a[1], a[2], b[1], b[2]);
  const heading  = lerpAngle(a[6] ?? straight, b[6] ?? straight, t);
  const between  = (i: 3 | 4 | 5 | 7 | 8, unit = 1) => {
    const [from, to] = [a[i] ?? b[i], b[i] ?? a[i]];
    return from === null || to === null ? null : lerp(from, to, t) * unit;
  };
  const estimated = s < track.points[0][0] || s > track.points[track.points.length - 1][0];
  return {
    icao24: track.icao24, callsign: track.callsign, lat, lon, heading,
    pressureFt: estimated ? null : between(3), satelliteFt: estimated ? null : between(4), air: estimated ? null : airAt(track, s),
    baroAltitude: between(8), velocity: between(5, 0.514444), verticalRate: between(7, 0.00508),
    originCountry: null, onGround: s <= (track.takeoffS ?? -Infinity) || s >= (track.landingS ?? Infinity), isNew: false, targetLat: b[1], targetLon: b[2], alpha: t,
    trackTier: 'interpolated', trackQuality: null,
    estimated,
    rebuilt: track.rebuilt,
  };
}

/** The speeds in the air at this second of the flight, each one between the two values around it. Null when none is near. */
export function airAt(track: HistoryTrack, s: number): AirSpeeds | null {
  const rows = track.air;
  if (!rows?.length) return null;
  let lo = 0, hi = rows.length;                            // the first row after this time
  while (lo < hi) { const mid = (lo + hi) >> 1; if (rows[mid][0] > s) hi = mid; else lo = mid + 1; }
  const at = (i: 1 | 2 | 3) => {
    let a = lo - 1, b = lo;
    while (a >= 0 && rows[a][i] === null && s - rows[a][0] <= MAX_GAP_S) a--;
    while (b < rows.length && rows[b][i] === null && rows[b][0] - s <= MAX_GAP_S) b++;
    const before = a >= 0 && s - rows[a][0] <= MAX_GAP_S ? rows[a] : null;
    const after  = b < rows.length && rows[b][0] - s <= MAX_GAP_S ? rows[b] : null;
    const from = before?.[i] ?? null, to = after?.[i] ?? null;
    return from !== null && to !== null ? lerp(from, to, (s - before![0]) / (after![0] - before![0])) : from ?? to;
  };
  const [indicatedKt, trueKt, mach] = [at(1), at(2), at(3)];
  return indicatedKt === null && trueKt === null && mach === null ? null : { indicatedKt, trueKt, mach };
}

/**
 * When the flight was the closest to this place (Unix seconds), along its recorded positions and between them.
 * Null when nothing is recorded.
 */
export function closestTime(track: HistoryTrack, lat: number, lon: number): number | null {
  const wide = Math.cos(lat * Math.PI / 180), p = track.points;
  let best: number | null = null, least = Infinity;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[Math.min(i + 1, p.length - 1)];
    const [ax, ay, bx, by] = [(a[2] - lon) * wide, a[1] - lat, (b[2] - lon) * wide, b[1] - lat];
    const [dx, dy] = [bx - ax, by - ay], length = dx * dx + dy * dy;
    const t = length > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / length)) : 0;
    const far = Math.hypot(ax + t * dx, ay + t * dy);
    if (far < least) { least = far; best = track.startUtc + a[0] + t * (b[0] - a[0]); }
  }
  return best;
}

/** When the next aircraft is on the map after this time (Unix seconds): a flight comes in, or one is back after a long gap. */
export function nextShown(tracks: readonly HistoryTrack[], utc: number): number | null {
  let next: number | null = null;
  for (const track of tracks) {
    const points = flown(track), s = utc - track.startUtc;
    if (!points.length || s > points[points.length - 1][0]) continue;
    let at = points[0][0];
    if (s >= at) {
      let lo = 0, hi = points.length - 1;                    // the first point after this time
      while (lo < hi) { const mid = (lo + hi) >> 1; if (points[mid][0] > s) hi = mid; else lo = mid + 1; }
      at = points[lo][0];
    }
    if (at > s && (next === null || track.startUtc + at < next)) next = track.startUtc + at;
  }
  return next;
}

/** Between two positions, along the curve that their speeds and tracks draw; straight without them. */
function place(a: HistoryPoint, b: HistoryPoint, span: number, t: number): [number, number] {
  if (a[5] === null || a[6] === null || b[5] === null || b[6] === null || span <= 0)
    return [lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  const slope = (p: HistoryPoint) => {
    const degrees = p[5]! * KT_TO_DEG_LAT_S * span, track = p[6]! * Math.PI / 180;
    return [degrees * Math.cos(track), degrees * Math.sin(track) / Math.cos(p[1] * Math.PI / 180)];
  };
  const [u, v] = [slope(a), slope(b)], t2 = t * t, t3 = t2 * t;
  const curve = (from: number, to: number, start: number, end: number) =>
    (2 * t3 - 3 * t2 + 1) * from + (t3 - 2 * t2 + t) * start + (3 * t2 - 2 * t3) * to + (t3 - t2) * end;
  return [curve(a[1], b[1], u[0], v[0]), curve(a[2], b[2], u[1], v[1])];
}

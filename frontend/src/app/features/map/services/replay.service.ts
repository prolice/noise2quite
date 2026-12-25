import { Injectable, computed, inject, signal } from '@angular/core';
import { bearingDeg, lerp, lerpAngle } from '../../../core/geo/geo';
import { HistoryPoint, HistoryTrack } from '../../../core/models/history.models';
import { InterpolatedAircraft, TrailPoint } from './aircraft-interpolation.service';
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
    this.seek(inside ? utc : Math.max(range.from, (this.history.tracks()[0]?.startUtc ?? range.from) + AFTER_START_S));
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
    const starts = this.history.tracks().map(t => t.startUtc + AFTER_START_S);     // in order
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
    for (const track of this.history.flights()) {
      const state = stateAt(track, utc);
      if (!state) continue;
      if (smooth) state.trackTier = 'smoothInterpolated';
      // It lands and leaves again soon after: both estimated ends can overlap. What is recorded wins.
      const other = states.findIndex(s => s.icao24 === track.icao24);
      if (other >= 0 && state.estimated) continue;
      if (other >= 0) states[other] = state; else states.push(state);
      this.present.set(track.icao24, track);
    }
    if (performance.now() - this.shownAt >= SHOW_EVERY_MS) {
      this.shownAt = performance.now();
      if (this.playing()) this.shown.set(utc);
      this.count.set(states.length);
    }
    return states;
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
  const between  = (i: 5 | 7 | 8, unit = 1) => {
    const [from, to] = [a[i] ?? b[i], b[i] ?? a[i]];
    return from === null || to === null ? null : lerp(from, to, t) * unit;
  };
  return {
    icao24: track.icao24, callsign: track.callsign, lat, lon, heading,
    baroAltitude: between(8), velocity: between(5, 0.514444), verticalRate: between(7, 0.00508),
    originCountry: null, onGround: s <= (track.takeoffS ?? -Infinity) || s >= (track.landingS ?? Infinity), isNew: false, targetLat: b[1], targetLon: b[2], alpha: t,
    trackTier: 'interpolated', trackQuality: null,
    estimated: s < track.points[0][0] || s > track.points[track.points.length - 1][0],
    rebuilt: track.rebuilt,
  };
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

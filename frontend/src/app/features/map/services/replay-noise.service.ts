import { tr } from '../../../core/i18n/i18n';
import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { Subscription } from 'rxjs';
import { PointNoiseLiveItem } from '../../../core/models/geo-json.models';
import { NoiseTimeline } from '../../../core/models/traffic.models';
import { ApiService } from '../../../core/services/api.service';
import { NoiseTickService, noiseAt, onlyAircraft } from './noise-tick.service';
import { ReplayService } from './replay.service';
import { TrackHistoryService } from './track-history.service';

/** The server gives 10 minutes at a time. */
const PART_S = 600;
/** What must be there in advance, in seconds of the viewer. */
const AHEAD_S = 20;
/** While the slider moves, nothing is asked. */
const SETTLE_MS = 150;
const RETRY_MS  = 10_000;
/** 5 hours. */
const MAX_PARTS = 30;

/**
 * Noise at the time of the replay. The server computes it from the tracks shown; here it is only
 * loaded in advance and handed to {@link NoiseTickService}, which the stations and popups read.
 */
@Injectable({ providedIn: 'root' })
export class ReplayNoiseService {
  private readonly api     = inject(ApiService);
  private readonly history = inject(TrackHistoryService);
  private readonly replay  = inject(ReplayService);
  private readonly tick    = inject(NoiseTickService);

  readonly active = signal(false);
  readonly error  = signal<string | null>(null);

  /** By start. Null: no traffic data during the whole part. */
  private readonly parts   = new Map<number, NoiseTimeline | null>();
  private readonly asked   = new Map<number, Subscription>();
  private readonly retryAt = new Map<number, number>();
  private readonly received = signal(0);
  private last = 0;
  private settle: ReturnType<typeof setTimeout> | null = null;
  private again: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    effect(() => {
      const on = this.active() && this.history.range() !== null;
      const utc = Math.floor(this.replay.shown());
      this.received();
      this.replay.flights();   // other flights are played: other levels
      if (on) untracked(() => this.show(utc));
    });
  }

  start(): void { this.active.set(true); }

  stop(): void {
    this.active.set(false);
    if (this.settle) clearTimeout(this.settle);
    if (this.again) clearTimeout(this.again);
    this.settle = this.again = null;
    this.asked.forEach(s => s.unsubscribe());
    this.asked.clear();
    this.parts.clear();
    this.retryAt.clear();
    this.error.set(null);
    this.tick.show(silence(this.tick.snapshot, 0));
  }

  /** The points have changed, or the person who sees them: what was loaded is no longer right. */
  reload(): void {
    this.asked.forEach(s => s.unsubscribe());
    this.asked.clear();
    this.parts.clear();
    this.retryAt.clear();
    this.received.update(n => n + 1);
  }

  private show(utc: number): void {
    const part = this.parts.get(partOf(utc));
    // Not there yet, or no data: no level, and never that of another moment.
    // Only some flights are played: the others are not heard either.
    const levels = part ? noiseAt(part, utc * 1000) : silence(this.tick.snapshot, utc);
    this.tick.show(part && this.replay.chosen() ? onlyAircraft(levels, icao24 => this.replay.plays(icao24, utc)) : levels);

    // A jump waits until the time stays in place; playing goes on without starting the wait again.
    const jump = Math.abs(utc - this.last) > 2 + this.replay.speed();
    this.last = utc;
    if (jump && this.settle) { clearTimeout(this.settle); this.settle = null; }
    this.settle ??= setTimeout(() => { this.settle = null; this.load(); }, SETTLE_MS);
  }

  private load(): void {
    const range = this.history.range();
    if (!this.active() || !range) return;
    const now = this.replay.now(), needed: number[] = [];
    const end = Math.min(range.to - 1, now + AHEAD_S * Math.max(1, this.replay.speed()));
    for (let start = partOf(Math.min(now, range.to - 1)); start <= end; start += PART_S) needed.push(start);

    // After a jump, the answers for the old place are of no use.
    for (const [start, request] of this.asked)
      if (!needed.includes(start)) { request.unsubscribe(); this.asked.delete(start); }

    for (const start of needed) {
      if (this.parts.has(start) || this.asked.has(start) || (this.retryAt.get(start) ?? 0) > Date.now()) continue;
      const request = new Subscription();
      this.asked.set(start, request);
      request.add(this.api.getHistoryNoise(start, PART_S / 60).subscribe({
        next:  part => { this.done(start); this.error.set(null); this.keep(start, part); },
        error: err  => {
          this.done(start);
          this.retryAt.set(start, Date.now() + RETRY_MS);
          // Paused, nothing else would ask again.
          if (this.again) clearTimeout(this.again);
          this.again = setTimeout(() => { this.again = null; this.load(); }, RETRY_MS + 100);
          this.error.set(err instanceof HttpErrorResponse && err.status === 429
            ? tr('Too many requests: the noise comes back in a minute.') : tr('The noise could not be loaded.'));
        },
      }));
    }
  }

  private done(start: number): void { this.asked.delete(start); this.retryAt.delete(start); }

  private keep(start: number, part: NoiseTimeline | null): void {
    this.parts.set(start, part);
    if (this.parts.size > MAX_PARTS) this.parts.delete(this.parts.keys().next().value!);
    this.received.update(n => n + 1);
  }
}

const partOf = (utc: number): number => Math.floor(utc / PART_S) * PART_S;

function silence(points: Map<string, PointNoiseLiveItem>, utc: number): Map<string, PointNoiseLiveItem> {
  const capturedAtUtc = new Date(utc * 1000).toISOString();
  return new Map([...points.keys()].map(pointId =>
    [pointId, { pointId, lpTotal_dB: 0, aircraftCount: 0, capturedAtUtc, hasData: false, contributions: [] }]));
}

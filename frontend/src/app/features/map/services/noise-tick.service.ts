import { Injectable, inject, OnDestroy } from '@angular/core';
import { BehaviorSubject, Subscription, filter, merge, timer } from 'rxjs';
import { PointNoiseLiveItem } from '../../../core/models/geo-json.models';
import { NoiseTimeline } from '../../../core/models/traffic.models';
import { TrafficOrchestrationService } from './traffic-orchestration.service';

/**
 * Shows, every second, the noise the server computed for the time shown on the map.
 *
 * The server sends the levels second by second up to its last poll, with the tracks
 * (GET /api/live). Nothing is computed or requested here.
 */
@Injectable({ providedIn: 'root' })
export class NoiseTickService implements OnDestroy {
  private readonly live = inject(TrafficOrchestrationService);

  private readonly _data = new BehaviorSubject<Map<string, PointNoiseLiveItem>>(new Map());

  /** pointId → noise at the time shown. Emits every second. */
  readonly data$ = this._data.asObservable();

  private _sub: Subscription | null = null;

  /** Idempotent. */
  start(): void {
    this._sub ??= merge(timer(0, 1_000), this.live.view$.pipe(filter(view => view !== null)))
      .subscribe(() => this._tick());
  }

  /** The last values stay on screen. */
  stop(): void {
    this._sub?.unsubscribe();
    this._sub = null;
  }

  /** For the replay, which has its own time: the live one must be stopped. */
  show(noise: Map<string, PointNoiseLiveItem>): void { this._data.next(noise); }

  ngOnDestroy(): void { this.stop(); }

  /** Synchronous read of the current level of a single point. */
  getLatest(pointId: string): PointNoiseLiveItem | undefined {
    return this._data.value.get(pointId);
  }

  get snapshot(): Map<string, PointNoiseLiveItem> {
    return this._data.value;
  }

  private _tick(): void {
    const noise = this.live.view$.value?.noise;
    if (noise) {
      this._data.next(noiseAt(noise, this.live.displayTimeMs()));
    } else if (this._data.value.size > 0) {
      // No data any more: no old level either.
      this._data.next(new Map([...this._data.value].map(([id, item]) => [id, silent(id, item.capturedAtUtc)])));
    }
  }
}

function silent(pointId: string, capturedAtUtc: string): PointNoiseLiveItem {
  return { pointId, lpTotal_dB: 0, aircraftCount: 0, capturedAtUtc, hasData: false, contributions: [] };
}

/**
 * The same levels with only the aircraft kept: each point then has the sum of what these add, `10·log₁₀(Σ 10^(Lp/10))`.
 * A point where none of them is heard has no level.
 */
export function onlyAircraft(points: Map<string, PointNoiseLiveItem>, keep: (icao24: string) => boolean): Map<string, PointNoiseLiveItem> {
  return new Map([...points].map(([id, item]) => {
    const all = item.contributions ?? [];
    const contributions = all.filter(c => keep(c.icao24));
    if (!item.hasData || contributions.length === all.length) return [id, item];
    if (!contributions.length) return [id, silent(id, item.capturedAtUtc)];
    const lpTotal_dB = 10 * Math.log10(contributions.reduce((sum, c) => sum + 10 ** (c.lp_dB / 10), 0));
    return [id, { ...item, lpTotal_dB, aircraftCount: contributions.length, contributions }];
  }));
}

/** Noise of every point at `timeMs`. Outside the timeline, no point has data. */
export function noiseAt(noise: NoiseTimeline, timeMs: number): Map<string, PointNoiseLiveItem> {
  const second        = Math.floor((timeMs - Date.parse(noise.startUtc)) / 1000);
  const capturedAtUtc = new Date(timeMs).toISOString();

  return new Map(noise.points.map(p => {
    const total = p.total_dB[second] ?? null;
    if (total === null) return [p.pointId, silent(p.pointId, capturedAtUtc)];

    const contributions = p.aircraft.flatMap(a => {
      const lp_dB = a.lp_dB[second - a.first] ?? null;
      return lp_dB === null ? [] : [{
        icao24: a.icao24, callsign: a.callsign, lp_dB, distance_m: a.distance_m[second - a.first] ?? 0,
      }];
    });
    return [p.pointId, {
      pointId: p.pointId, lpTotal_dB: total, aircraftCount: contributions.length,
      capturedAtUtc, hasData: true, contributions,
    }];
  }));
}

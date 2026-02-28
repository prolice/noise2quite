import { Injectable, inject, OnDestroy } from '@angular/core';
import { BehaviorSubject, Subject, Subscription, throttleTime, switchMap, catchError, of } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { PointNoiseLiveItem, VisibleAircraftPosition } from '../../../core/models/geo-json.models';
import { InterpolatedAircraft } from './aircraft-interpolation.service';

/**
 * NoiseTickService — client-driven noise computation.
 *
 * Instead of polling a server-side ticker, this service:
 *   1. Receives the exact interpolated aircraft positions from the animation loop
 *      via pushInterpolatedFrame() (called ~12 fps but throttled to 1 Hz).
 *   2. Converts each InterpolatedAircraft to a VisibleAircraftPosition DTO.
 *   3. POSTs them to /api/points/noise/compute.
 *   4. The backend computes Lp using the EXACT same 3-D geometry the user sees
 *      — correct in both live mode (dead-reckoned forward) and delayed mode
 *        (interpolated 30 s behind).
 *
 * This eliminates the synchronisation gap between the frontend animation and
 * the server-side dead-reckoning ticker entirely.
 */
@Injectable({ providedIn: 'root' })
export class NoiseTickService implements OnDestroy {
  private readonly api = inject(ApiService);

  private readonly _data = new BehaviorSubject<Map<string, PointNoiseLiveItem>>(new Map());

  /** Live map of pointId → latest noise item.  Emits after every backend response. */
  readonly data$ = this._data.asObservable();

  // Frame subject: animation loop pushes here; throttleTime(1000) ensures
  // at most one backend call per second regardless of animation frame rate.
  private readonly _frames$ = new Subject<VisibleAircraftPosition[]>();

  private _sub:     Subscription | null = null;
  private _running  = false;

  /**
   * Number of airborne aircraft in the last pushed frame.
   * Exposed so the map can show a "computing" state on VNP icons when
   * aircraft are visible but noise results haven't arrived yet (e.g. on startup).
   */
  private _lastAirborneCount = 0;
  get lastAirborneCount(): number { return this._lastAirborneCount; }

  /**
   * Timestamp (ms) of when the last frame was pushed to the backend.
   * Allows callers to detect "pending" state: pushed recently but no result yet.
   */
  private _lastFramePushedMs = 0;
  get lastFramePushedMs(): number { return this._lastFramePushedMs; }

  /** True when a compute request is in-flight (frame pushed, result not yet received). */
  private _pendingCompute = false;
  get pendingCompute(): boolean { return this._pendingCompute; }

  /** Start the noise compute pipeline (idempotent). */
  start(): void {
    if (this._running) return;
    this._running = true;

    this._sub = this._frames$.pipe(
      // One backend call per second — drop intermediate frames
      throttleTime(1_000, undefined, { leading: true, trailing: true }),
      switchMap(aircraft => {
        if (aircraft.length === 0) {
          this._pendingCompute = false;
          return of([] as PointNoiseLiveItem[]);
        }
        this._pendingCompute = true;
        return this.api.computeNoiseFromVisible(aircraft).pipe(
          catchError(() => { this._pendingCompute = false; return of([] as PointNoiseLiveItem[]); })
        );
      })
    ).subscribe(list => {
      this._pendingCompute = false;
      if (list.length === 0) return;
      // Merge new results into the existing map — keep contributions from
      // any point that wasn't returned in this batch (e.g. points with no aircraft)
      const prev = new Map<string, PointNoiseLiveItem>(this._data.value);
      list.forEach(r => prev.set(r.pointId, r));
      this._data.next(prev);
    });
  }

  stop(): void {
    this._sub?.unsubscribe();
    this._sub     = null;
    this._running = false;
  }

  ngOnDestroy(): void { this.stop(); }

  /**
   * Called by the map animation loop on every rendered frame.
   * Throttled to 1 Hz inside the pipeline.
   */
  pushInterpolatedFrame(interpolated: InterpolatedAircraft[]): void {
    if (!this._running) return;

    const positions = this._toPositions(interpolated);
    this._lastAirborneCount = positions.length;
    if (positions.length > 0) {
      this._lastFramePushedMs = Date.now();
    }
    this._frames$.next(positions);
  }

  /**
   * Force an immediate noise compute — bypasses the 1-second throttle.
   * Call this after creating/updating a VNP so the new point gets a value
   * instantly without waiting for the next tick.
   */
  forceCompute(interpolated: InterpolatedAircraft[]): void {
    if (!this._running) return;
    const positions = this._toPositions(interpolated);
    if (positions.length === 0) return;

    this.api.computeNoiseFromVisible(positions).pipe(
      catchError(() => of([] as PointNoiseLiveItem[]))
    ).subscribe(list => {
      if (list.length === 0) return;
      const map = new Map<string, PointNoiseLiveItem>(this._data.value);
      list.forEach(r => map.set(r.pointId, r));
      this._data.next(map);
    });
  }

  private _toPositions(interpolated: InterpolatedAircraft[]): VisibleAircraftPosition[] {
    return interpolated
      .filter(a => !a.onGround)
      .map(a => ({
        icao24:       a.icao24,
        callsign:     a.callsign,
        latitude:     a.lat,
        longitude:    a.lon,
        baroAltitude: a.baroAltitude,
        trueTrack:    a.heading,
        velocity:     a.velocity,
        onGround:     false,
        verticalRate: a.verticalRate ?? null,
      }));
  }

  /** Synchronous read of the current Lp for a single point. */
  getLatest(pointId: string): PointNoiseLiveItem | undefined {
    return this._data.value.get(pointId);
  }

  get snapshot(): Map<string, PointNoiseLiveItem> {
    return this._data.value;
  }
}


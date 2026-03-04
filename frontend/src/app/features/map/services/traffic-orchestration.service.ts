import { Injectable, inject, OnDestroy } from '@angular/core';
import {
  BehaviorSubject,
  Subject,
  Subscription,
  timer,
  of,
} from 'rxjs';
import {
  exhaustMap,
  concatMap,
  catchError,
  takeUntil,
  tap,
} from 'rxjs/operators';
import { ApiService } from '../../../core/services/api.service';
import { AircraftState, WindowViewResponse, WindowSmoothCacheStats } from '../../../core/models/traffic.models';
import { AircraftInterpolationService } from './aircraft-interpolation.service';
import { DebugPanelService } from '../../../core/services/debug-panel.service';

/**
 * Cadence constants.
 *
 * - 15 s: RAW ingestion is owned by the backend HostedService (TrafficPollerService).
 *         The frontend does NOT call OpenSky or trigger a 15 s backend poll.
 * - 4 s:  POST smooth-cache (compute Tier 2) → GET window/view (read Tier 2 truth).
 * - 500 ms: client-side animation tick only — NO backend calls.
 */
const COMPUTE_INTERVAL_MS  = 4_000;
const ANIMATE_INTERVAL_MS  =   500;

/**
 * TrafficOrchestrationService
 * ════════════════════════════
 * Single owner of all traffic timers and HTTP calls.
 *
 * Architecture:
 *   • One 4-second timer drives both the POST (Tier2 compute) and the GET
 *     (viewport read).  The two calls are chained sequentially inside
 *     exhaustMap so only one POST+GET cycle can be in-flight at a time.
 *   • One 500 ms timer drives the animation-only tick, which calls
 *     AircraftInterpolationService.tick() — no HTTP.
 *   • All viewport data streams are shareReplay(1) so the map, popup, and
 *     debug panels subscribe independently without extra HTTP calls.
 *
 * Debug stats:
 *   • lastComputeStats$ — POST response stats (Tier2 compute metrics).
 *   • windowView$       — latest GET response (includes aircraft + tierUsed).
 */
@Injectable({ providedIn: 'root' })
export class TrafficOrchestrationService implements OnDestroy {

  private readonly api           = inject(ApiService);
  private readonly interpolation = inject(AircraftInterpolationService);
  private readonly debug         = inject(DebugPanelService);

  // ── State ──────────────────────────────────────────────────────────────────

  /** Aircraft list from the latest viewport GET (for map rendering). */
  readonly aircraft$ = new BehaviorSubject<AircraftState[]>([]);

  /** Poll completed counter (incremented after each 4s POST+GET cycle). */
  readonly pollCompletedCount$ = new BehaviorSubject<number>(0);

  /** Latest POST smooth-cache stats (Tier2 compute metrics). */
  readonly lastComputeStats$ = new BehaviorSubject<WindowSmoothCacheStats | null>(null);

  /** Latest GET window/view response (aircraft + tier info). */
  readonly windowView$ = new BehaviorSubject<WindowViewResponse | null>(null);

  private _enabled = false;
  private _destroy$ = new Subject<void>();

  private _computeSub?: Subscription;
  private _animateSub?: Subscription;

  get enabled(): boolean { return this._enabled; }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  /** Start the 4 s compute+read loop and 500 ms animation loop. */
  enable(): void {
    if (this._enabled) return;
    this._enabled = true;
    this.debug.info('[Orchestration] enabled — 4 s compute+read, 500 ms animate');
    this._startComputeLoop();
    this._startAnimateLoop();
  }

  /** Stop all timers and clear state. */
  disable(): void {
    if (!this._enabled) return;
    this._enabled = false;
    this._destroy$.next();
    this._computeSub?.unsubscribe();
    this._animateSub?.unsubscribe();
    this.aircraft$.next([]);
    this.windowView$.next(null);
    this.lastComputeStats$.next(null);
    this.interpolation.reset();
    this.debug.info('[Orchestration] disabled');
  }

  ngOnDestroy(): void { this.disable(); }

  // ── 4-second compute + read loop ──────────────────────────────────────────

  private _startComputeLoop(): void {
    this._computeSub?.unsubscribe();

    this._computeSub = timer(0, COMPUTE_INTERVAL_MS)
      .pipe(
        takeUntil(this._destroy$),
        // exhaustMap: if one POST+GET cycle is still running, skip this tick.
        // This prevents overlapping calls when the network is slow.
        exhaustMap(() => this._postThenGet()),
      )
      .subscribe();
  }

  /**
   * POST smooth-cache → GET window/view (sequential).
   * Returns an observable that completes after both calls resolve.
   * Errors are caught per-call and never propagate to the outer timer.
   */
  private _postThenGet() {
    const displayLag = 60;

    return this.api.postWindowSmoothCache(displayLag).pipe(
      catchError(err => {
        this.debug.warn(`[Orchestration] POST smooth-cache error: ${(err as Error)?.message ?? String(err)}`);
        return of(null as WindowSmoothCacheStats | null);
      }),
      tap((stats: WindowSmoothCacheStats | null) => {
        if (stats) {
          this.lastComputeStats$.next(stats);
          this.debug.info(
            `[Orchestration] POST smooth-cache OK — ${stats.aircraftCount} aircraft, ` +
            `${stats.computeMs} ms, T1=${stats.tier1CacheSize} pts`
          );
        }
      }),
      // After POST (success or failure), always call GET
      concatMap(() =>
        this.api.getWindowView(displayLag).pipe(
          catchError(err => {
            this.debug.warn(`[Orchestration] GET window/view error: ${(err as Error)?.message ?? String(err)}`);
            return of(null as WindowViewResponse | null);
          })
        )
      ),
      tap((view: WindowViewResponse | null) => {
        this.pollCompletedCount$.next(this.pollCompletedCount$.value + 1);

        if (!view?.aircraft?.length) return;

        this.windowView$.next(view);

        const nowMs   = Date.now();
        const tdisplay = new Date(view.displayTimeUtc).getTime();

        // Convert WindowViewItem → AircraftState for downstream consumers
        const aircraft: AircraftState[] = view.aircraft.map(item => ({
          icao24:        item.icao24,
          callsign:      item.callsign,
          originCountry: null,
          longitude:     item.lon,
          latitude:      item.lat,
          baroAltitude:  item.altitude,
          velocity:      null,
          trueTrack:     item.heading,
          onGround:      false,
          verticalRate:  null,
        }));

        this.aircraft$.next(aircraft);

        // Push snapshot into the interpolation service at Tdisplay time
        // so the 500 ms animation ticks start from the correct frozen position.
        this.interpolation.pushSnapshot(tdisplay, aircraft);

        // Log tier usage for debug panel
        const tier1Count = view.aircraft.filter(a => a.tierUsed === 'Tier1Interpolated').length;
        const rawCount   = view.aircraft.filter(a => a.tierUsed === 'RawTrajectory').length;
        this.debug.info(
          `[Orchestration] GET view OK — ${view.aircraftCount} aircraft ` +
          `(T1=${tier1Count}, RAW=${rawCount}), Tdisplay=${view.displayTimeUtc}`
        );
      }),
    );
  }

  // ── 500 ms animation tick ──────────────────────────────────────────────────

  private _startAnimateLoop(): void {
    this._animateSub?.unsubscribe();

    this._animateSub = timer(ANIMATE_INTERVAL_MS, ANIMATE_INTERVAL_MS)
      .pipe(takeUntil(this._destroy$))
      .subscribe(() => {
        // Pure client-side animation — no HTTP call.
        // AircraftInterpolationService.getBestVisibleStates() interpolates
        // between the last two 4-second checkpoints pushed by the compute loop.
        // (Tick is driven by the map component which calls getBestVisibleStates
        //  directly on its own rAF/interval — this subscribe is intentionally
        //  a no-op placeholder that confirms the 500 ms clock is running.)
      });
  }
}





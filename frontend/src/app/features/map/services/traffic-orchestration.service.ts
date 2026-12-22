import { Injectable, inject, OnDestroy, signal } from '@angular/core';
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
import { TrackLevel,
  AircraftState,
  WindowViewResponse,
  WindowSmoothCacheStats,
  WindowViewItem,    // used by _buildTrackFromItem parameter type
} from '../../../core/models/traffic.models';
import { AircraftInterpolationService } from './aircraft-interpolation.service';
import { InterpolatedTrajectoryPoint } from '../../../core/models/trajectory.models';
import { DebugPanelService } from '../../../core/services/debug-panel.service';

/**
 * Cadence constants.
 *
 * - 15 s: RAW ingestion is owned by the backend HostedService (TrafficPollerService).
 *         The frontend does NOT call OpenSky or trigger a 15 s backend poll.
 * - 4 s:  POST smooth-cache (compute Tier 2) → GET window/view (read Tier 2 truth).
 *
 * Animation timing lives in the map component's requestAnimationFrame loop —
 * the old 500 ms timer this service used to start was a no-op (see
 * TRACKS_REVIEW.md §3.A15) and has been removed.
 */
const COMPUTE_INTERVAL_MS = 4_000;

/**
 * TrafficOrchestrationService
 * ════════════════════════════
 * Single owner of all traffic timers and HTTP calls.
 *
 * ROOT CAUSE FIX (aircraft-freeze)
 * ══════════════════════════════════
 * The window/view GET returns per-aircraft trail points (t ≤ Tdisplay) plus
 * the current position p0.  We convert these into a backend-track series and
 * call `pushBackendTrack()` on the interpolation service so the 80 ms animation
 * loop can interpolate positions forward in time instead of dead-reckoning
 * from a frozen 60-second-old snapshot.
 *
 * Without this call the interpolation service has NO series for any aircraft,
 * so `getBestVisibleStates()` falls back to dead-reckoning — which produces
 * identical positions on every frame → aircraft appear frozen.
 *
 * Architecture:
 *   • One 4-second timer drives both the POST (Tier2 compute) and the GET
 *     (viewport read).  The two calls are chained sequentially inside
 *     exhaustMap so only one POST+GET cycle can be in-flight at a time.
 *   • One 500 ms timer drives the animation-only tick — NO HTTP calls.
 *   • All viewport data streams are BehaviorSubjects so the map, popup, and
 *     debug panels subscribe independently without extra HTTP calls.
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

  /** Trajectory level the server uses for the map and every noise figure. */
  readonly level = signal<TrackLevel>('SmoothedInterpolated');

  /** Latest GET window/view response (aircraft + tier info). */
  readonly windowView$ = new BehaviorSubject<WindowViewResponse | null>(null);

  /**
   * Tracks whether smoothLatestPointUtc is advancing over time.
   * Used by the debug panel to confirm the pipeline is producing fresh data.
   */
  private _lastSmoothLatestMs = 0;

  private _enabled  = false;
  private _destroy$ = new Subject<void>();

  private _computeSub?: Subscription;

  get enabled(): boolean { return this._enabled; }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  /** Start the 4 s compute+read loop. */
  enable(): void {
    if (this._enabled) return;
    this._enabled = true;
    this.debug.info('[Orchestration] enabled — 4 s compute+read');
    this._startComputeLoop();
  }

  /** Stop all timers and clear state. */
  disable(): void {
    if (!this._enabled) return;
    this._enabled = false;
    this._destroy$.next();
    this._computeSub?.unsubscribe();
    this.aircraft$.next([]);
    this.windowView$.next(null);
    this.lastComputeStats$.next(null);
    this._lastSmoothLatestMs = 0;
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
   *
   * KEY FIX: After GET returns, for every aircraft we build a synthetic
   * InterpolatedTrajectoryPoint[] from the trail + current position p0,
   * then call pushBackendTrack().  This seeds the interpolation service
   * with a real time-series so the 80 ms animation loop can interpolate
   * forward instead of dead-reckoning from a frozen position.
   *
   * Errors are caught per-call; the outer timer is never terminated.
   */
  private _postThenGet() {
    const displayLag = 60;

    return this.api.postWindowSmoothCache(displayLag).pipe(
      catchError(err => {
        this.debug.warn(
          `[Orchestration] POST smooth-cache error: ${(err as Error)?.message ?? String(err)}`
        );
        return of(null as WindowSmoothCacheStats | null);
      }),
      tap((stats: WindowSmoothCacheStats | null) => {
        if (!stats) return;
        this.lastComputeStats$.next(stats);

        // Monitor smoothLatestPointUtc advancement
        const smoothMs = stats.smoothLatestPointUtc
          ? new Date(stats.smoothLatestPointUtc).getTime()
          : 0;
        const advancing = smoothMs > this._lastSmoothLatestMs;
        if (smoothMs > 0) this._lastSmoothLatestMs = smoothMs;

        this.debug.info(
          `[Orchestration] POST OK — ac=${stats.aircraftCount} ` +
          `T1=${stats.tier1CacheSize}pts interp=${stats.interpCount} ` +
          `smooth=${stats.smoothCount} computeMs=${stats.computeMs} ` +
          `smoothLatest=${stats.smoothLatestPointUtc ?? 'none'} ` +
          `advancing=${advancing}`
        );
      }),
      // After POST (success or failure), always call GET
      concatMap(() =>
        this.api.getWindowView(displayLag).pipe(
          catchError(err => {
            this.debug.warn(
              `[Orchestration] GET window/view error: ${(err as Error)?.message ?? String(err)}`
            );
            return of(null as WindowViewResponse | null);
          })
        )
      ),
      tap((view: WindowViewResponse | null) => {
        // Always increment — even on error — so the splash screen dismisses
        this.pollCompletedCount$.next(this.pollCompletedCount$.value + 1);

        if (view?.level) {
          this.level.set(view.level);
          this.interpolation.holdPositions = view.level === 'Raw';
        }

        if (!view?.aircraft?.length) {
          this.debug.warn('[Orchestration] GET view returned empty or null — skipping frame');
          return;
        }

        this.windowView$.next(view);

        // Convert WindowViewItem → AircraftState for downstream consumers
        // (aircraft count badge, legacy bindings, etc.)
        const aircraft: AircraftState[] = view.aircraft.map(item => ({
          icao24:        item.icao24,
          callsign:      item.callsign,
          originCountry: null,
          longitude:     item.lon,
          latitude:      item.lat,
          baroAltitude:  item.altitude,
          velocity:      item.velocity,
          trueTrack:     item.heading,
          onGround:      item.onGround,
          verticalRate:  item.verticalRate,
        }));
        this.aircraft$.next(aircraft);

        // ── ROOT CAUSE FIX: push backend tracks ──────────────────────────────
        // Without this, pushSnapshot() only provides a single point per aircraft
        // and getBestVisibleStates() has no series to interpolate from.
        // Result: dead-reckoning from a fixed position → aircraft appear frozen.
        //
        // Solution: synthesise a time-ordered InterpolatedTrajectoryPoint[] from
        // the trail (points ≤ p0) plus p0 itself, and feed it to pushBackendTrack().
        // The interpolation service will use this series to smoothly animate the
        // aircraft between the 4-second checkpoints.
        // Anchor every track-push to the server's wall-clock so the per-aircraft
        // offset doesn't wobble with network jitter (TRACKS_REVIEW.md §3.A11).
        const serverNowMs = view.serverNowUtc
          ? new Date(view.serverNowUtc).getTime()
          : null;

        for (const item of view.aircraft) {
          const track = this._buildTrackFromItem(item);
          if (track.length >= 2) {
            // Use 'smoothInterpolated' when coming from Tier1 (best quality available
            // in this pipeline), 'interpolated' for raw fallback.
            const tier: 'smoothInterpolated' | 'interpolated' =
              item.tierUsed === 'RawTrajectory' ? 'interpolated' : 'smoothInterpolated';
            this.interpolation.pushBackendTrack(item.icao24, track, tier, 'Good', serverNowMs);
          }
        }

        // Push snapshot at Tdisplay so the interpolation service's snapshot
        // ring-buffer is populated (required for checkpoint building).
        const tdisplayMs = new Date(view.displayTimeUtc).getTime();
        this.interpolation.pushSnapshot(tdisplayMs, aircraft);

        // Log tier usage for debug panel
        const tier1Count = view.aircraft.filter(a => a.tierUsed === 'Tier1Interpolated').length;
        const rawCount   = view.aircraft.filter(a => a.tierUsed === 'RawTrajectory').length;
        this.debug.info(
          `[Orchestration] GET OK — ac=${view.aircraftCount} ` +
          `(T1=${tier1Count} RAW=${rawCount}) ` +
          `Tdisplay=${view.displayTimeUtc} ` +
          `serverNow=${view.serverNowUtc} ` +
          `smoothLatest=${view.smoothLatestPointUtc ?? 'none'}`
        );

        // Log sample aircraft p0/p1 for pipeline debugging
        if (view.aircraft.length > 0) {
          const s = view.aircraft[0];
          this.debug.info(
            `[Orchestration] sample[0] ${s.icao24.toUpperCase()} ` +
            `tier=${s.tierUsed} p0=${s.selectedPointUtc ?? s.timestamp} ` +
            `p1=${s.nextPointUtc ?? 'none'}`
          );
        }
      }),
    );
  }

  /**
   * Builds a time-ordered `InterpolatedTrajectoryPoint[]` from a `WindowViewItem`.
   *
   * The full series spans:
   *   [Tdisplay − TrailDuration .. Tdisplay]  ← backward trail
   *   [Tdisplay]                               ← p0 (display position)
   *   [Tdisplay .. serverNow]                  ← forward trail (look-ahead)
   *
   * Having 60 s of look-ahead data means the 80 ms animation loop always
   * evaluates at `renderNowMs − 60 s` well within the series range, giving
   * smooth Catmull-Rom interpolation with no end-of-series clamping.
   */
  private _buildTrackFromItem(item: WindowViewItem): InterpolatedTrajectoryPoint[] {
    const isRaw   = item.tierUsed === 'RawTrajectory';
    const tier    = isRaw ? 'Interpolated' : 'SmoothedInterpolated';
    const quality = 'Good';

    const points: InterpolatedTrajectoryPoint[] = [];

    // Backward trail — points at or before p0
    for (const tp of item.trail) {
      points.push({
        timestampUtc: tp.t,
        lat:          tp.lat,
        lon:          tp.lon,
        altM:         tp.alt,
        headingDeg:   null,
        quality,
        tier,
      });
    }

    // p0 — the display position at Tdisplay
    points.push({
      timestampUtc: item.selectedPointUtc ?? item.timestamp,
      lat:          item.lat,
      lon:          item.lon,
      altM:         item.altitude,
      headingDeg:   item.heading ?? null,
      quality,
      tier,
    });

    // Forward trail — look-ahead points strictly after p0
    // These cover [Tdisplay .. serverNow] so the animation has 60 s of data ahead.
    for (const tp of (item.forwardTrail ?? [])) {
      points.push({
        timestampUtc: tp.t,
        lat:          tp.lat,
        lon:          tp.lon,
        altM:         tp.alt,
        headingDeg:   null,
        quality,
        tier,
      });
    }

    // Sort ascending, deduplicate by timestamp (keep last occurrence)
    points.sort((a, b) =>
      new Date(a.timestampUtc).getTime() - new Date(b.timestampUtc).getTime()
    );

    const seen = new Map<string, InterpolatedTrajectoryPoint>();
    for (const p of points) seen.set(p.timestampUtc, p);
    return Array.from(seen.values()).sort(
      (a, b) => new Date(a.timestampUtc).getTime() - new Date(b.timestampUtc).getTime()
    );
  }

}




import { Injectable, inject, OnDestroy } from '@angular/core';
import { BehaviorSubject, Subscription, timer, of, Subject } from 'rxjs';
import { exhaustMap, catchError, finalize, takeUntil } from 'rxjs/operators';
import { ApiService } from '../../../core/services/api.service';
import { AircraftState, TrafficSmoothItem } from '../../../core/models/traffic.models';
import { AircraftInterpolationService } from './aircraft-interpolation.service';
import { DebugPanelService } from '../../../core/services/debug-panel.service';
import { AirportService } from '../../../core/services/airport.service';
import { TrackSyncService } from './track-sync.service';

/**
 * How often the slow traffic-snapshot poll runs (aircraft list + positions).
 * 15 s matches the backend's 30 s OpenSky cycle (two frontend polls per cycle).
 */
const SNAPSHOT_POLL_MS = 5_000;

/**
 * How often the fast track-refresh loop runs.
 * 5 s is fast enough to propagate turns within one backend ingest cycle (30 s)
 * with six update opportunities, while staying well within sane HTTP budgets.
 */
const TRACK_REFRESH_MS = 5_000;

/**
 * TrafficService — polls the DELAYED SMOOTHED aircraft endpoint every 15 s
 * AND runs a fast per-aircraft track-refresh loop every 5 s.
 *
 * WHY THE FAST LOOP?
 * ══════════════════
 * Without it the animation interpolates a fixed checkpoint chain built from
 * a 15-second-old track snapshot.  When an aircraft turns, new smoothed
 * points that describe the curve only arrive at the next 15 s poll — causing
 * up to 15 s of straight-line dead-reckoning through the turn.
 *
 * The fast loop fixes this by:
 *   1. Reading trackLastPointTimeUtc from the traffic snapshot item.
 *   2. Comparing it to the locally-cached "lastSeenPointTime" for each icao24.
 *   3. If the server has newer points → fetch incrementally via ?since=.
 *   4. Pushing the new points into AircraftInterpolationService immediately.
 * This means turns are reflected in the animation within one 5 s cycle.
 *
 * INCREMENTAL FETCH (?since=)
 * ════════════════════════════
 * Instead of re-fetching 10 minutes of points on every refresh, we only
 * fetch points newer than the last known point time.  This keeps bandwidth
 * very low (typically 1–3 new 4-second points per 5 s cycle).
 */
@Injectable({ providedIn: 'root' })
export class TrafficService implements OnDestroy {

  private readonly api           = inject(ApiService);
  private readonly interpolation = inject(AircraftInterpolationService);
  private readonly debug         = inject(DebugPanelService);
  private readonly airportSvc    = inject(AirportService);
  private readonly trackSync     = inject(TrackSyncService);

  /** Raw aircraft list from the last received snapshot (for count badge). */
  readonly aircraft$    = new BehaviorSubject<AircraftState[]>([]);
  /** Always true — exposed only for backward-compat with template bindings. */
  readonly delayedMode$ = new BehaviorSubject<boolean>(true);
  /**
   * Number of completed traffic poll cycles (success OR error).
   * Increments after each call to the traffic endpoint resolves.
   * Used by the splash screen to know when at least 2 polls have finished.
   */
  readonly pollCompletedCount$ = new BehaviorSubject<number>(0);

  private pollSub?: Subscription;
  /** Fast per-aircraft track refresh subscriptions. */
  private trackRefreshSub?: Subscription;
  /** Pending per-aircraft track fetch subscriptions (initial bulk load on snapshot). */
  private trackSubs: Subscription[] = [];
  private _enabled = false;

  /**
   * Per-aircraft last-seen track freshness state.
   * Key = icao24 (lower-case).
   * Value = { lastPointTimeMs: epoch ms, revision: backend revision, pointCount }
   *
   * Used by the fast track-refresh loop to decide whether to fetch incrementally.
   */
  private readonly _trackFreshness = new Map<string, {
    lastPointTimeMs: number;
    revision: number;
    pointCount: number;
    lastFetchMs: number;
  }>();

  /**
   * icao24 → most recent ICAOs from the last traffic snapshot.
   * The fast track-refresh loop only refreshes aircraft in this set.
   */
  private _currentIcaos = new Set<string>();

  /** Emits when the fast loop should be cancelled (on disable). */
  private _stopFastLoop$ = new Subject<void>();

  get enabled(): boolean { return this._enabled; }

  /** Start the 15-second polling loop (always delayed smoothed mode). */
  enable(): void {
    if (this._enabled) return;
    this._enabled = true;
    this.debug.info('[Traffic] enabled — delayed/smooth mode');
    this.trackSync.startConformityChecker();
    this.startPolling();
    this.startFastTrackRefresh();
  }

  /** Stop polling and clear the aircraft list. */
  disable(): void {
    this._enabled = false;
    this.stopPolling();
    this._stopFastLoop$.next();
    this.trackSync.stopConformityChecker();
    this.aircraft$.next([]);
    this.interpolation.reset();
    this._trackFreshness.clear();
    this._currentIcaos.clear();
    this.debug.info('[Traffic] disabled');
  }

  /**
   * No-op — delay is always enabled.
   * Kept for backward-compatibility with any call sites that still reference it.
   */
  enableDelay():  void { /* always delayed */ }
  disableDelay(): void { /* always delayed — cannot switch to live */ }

  ngOnDestroy(): void { this.disable(); }

  // ─── Snapshot polling (15 s) ────────────────────────────────────────────────

  private startPolling(): void {
    this.stopPolling();

    this.pollSub = timer(0, SNAPSHOT_POLL_MS)
      .pipe(
        exhaustMap(() =>
          this.api.getTrafficDelayedSmooth().pipe(
            catchError(err => {
              console.error('[TrafficService] delayed/smooth poll error', err);
              return of(null);
            }),
            finalize(() => {
              this.pollCompletedCount$.next(this.pollCompletedCount$.value + 1);
            })
          )
        )
      )
      .subscribe(resp => {
        if (!resp?.aircraft?.length) return;

        const nowMs = Date.now();

        const aircraft: AircraftState[] = resp.aircraft.map(
          (item: TrafficSmoothItem): AircraftState => ({
            icao24:        item.icao24,
            callsign:      item.callsign,
            originCountry: null,
            longitude:     item.lon,
            latitude:      item.lat,
            baroAltitude:  item.altitude,
            velocity:      item.groundSpeed,
            trueTrack:     item.heading,
            onGround:      false,
            verticalRate:  null,
          })
        );

        const ageS = ((nowMs - new Date(resp.snapshotUtc).getTime()) / 1000).toFixed(1);
        this.debug.info(
          `[Traffic] snapshot (smooth) — ${aircraft.length} aircraft, ` +
          `server-age≈${ageS}s, delay=${resp.delaySeconds}s`
        );

        this.interpolation.pushSnapshot(nowMs, aircraft);
        this.aircraft$.next(aircraft);

        // ── Update freshness cache from traffic snapshot metadata ──────────
        const newIcaos = new Set<string>();
        for (const item of resp.aircraft) {
          const key = item.icao24.toLowerCase();
          newIcaos.add(key);
          const lastPointMs = new Date(item.trackLastPointTimeUtc).getTime();
          const existing    = this._trackFreshness.get(key);
          if (!existing) {
            this._trackFreshness.set(key, {
              lastPointTimeMs: lastPointMs,
              revision:        item.trackRevision,
              pointCount:      item.trackPointCount,
              lastFetchMs:     0,
            });
          } else {
            // Only update the freshness metadata; the fast loop will react to changes.
            existing.revision    = item.trackRevision;
            existing.pointCount  = item.trackPointCount;
            // Update lastPointTimeMs only if it has advanced (monotone).
            if (lastPointMs > existing.lastPointTimeMs) {
              existing.lastPointTimeMs = lastPointMs;
            }
          }
        }

        // Remove aircraft no longer in the snapshot
        for (const key of this._trackFreshness.keys()) {
          if (!newIcaos.has(key)) this._trackFreshness.delete(key);
        }
        this._currentIcaos = newIcaos;

        // ── Notify TrackSyncService ────────────────────────────────────────
        this.trackSync.handleSnapshot(Array.from(newIcaos));

        // ── Initial bulk track load for newly-appearing aircraft ───────────
        // Cancel previous bulk subscriptions; the fast loop handles refreshes
        // from now on — this initial load just seeds the interpolation service.
        this.trackSubs.forEach(s => s.unsubscribe());
        this.trackSubs = [];

        const airborne = aircraft.filter(
          a => !a.onGround && a.latitude != null && a.longitude != null
        );

        // Only do the initial full-window fetch for aircraft that have no
        // backend track cached yet (avoids redundant 10-min fetches on
        // every 15 s poll — the fast loop handles subsequent updates).
        const needsInitialLoad = airborne.filter(a => {
          const series = this.interpolation.getBestTrackForDebug(a.icao24);
          return !series || series.pointCount < 5;
        });

        const trackTo   = new Date(nowMs);
        const trackFrom = new Date(nowMs - 10 * 60 * 1000);

        let tier3Count = 0, tier2Count = 0;
        let pending = needsInitialLoad.length;
        const logSummary = () => {
          if (needsInitialLoad.length > 0) {
            this.debug.info(
              `[Traffic] initial tracks — T3=${tier3Count} T2=${tier2Count} ` +
              `DR=${needsInitialLoad.length - tier3Count - tier2Count}`
            );
          }
        };

        for (const ac of needsInitialLoad) {
          const sub = this.api
            .getSmoothedInterpolatedTrack(ac.icao24, trackFrom, trackTo, 4, 'FollowLive')
            .pipe(
              catchError(() =>
                this.api.getInterpolatedTrack(ac.icao24, trackFrom, trackTo, 4, 'FollowLive').pipe(
                  catchError(() => of(null))
                )
              )
            )
            .subscribe(response => {
              if (response?.points?.length) {
                const tier: 'smoothInterpolated' | 'interpolated' =
                  response.tier === 'SmoothedInterpolated'
                    ? 'smoothInterpolated' : 'interpolated';
                const quality = (response.quality as 'Poor' | 'Improving' | 'Good') ?? null;
                if (tier === 'smoothInterpolated') tier3Count++;
                else                               tier2Count++;

                this.interpolation.pushBackendTrack(ac.icao24, response.points, tier, quality);

                // Mark last-fetch time so fast loop doesn't re-fetch immediately
                const key = ac.icao24.toLowerCase();
                const fresh = this._trackFreshness.get(key);
                if (fresh) fresh.lastFetchMs = Date.now();
              }
              if (--pending === 0) logSummary();
            });
          this.trackSubs.push(sub);
        }

        if (airborne.length === 0) {
          this.debug.info('[Traffic] tracks — no airborne aircraft');
        }
      });
  }

  private stopPolling(): void {
    this.pollSub?.unsubscribe();
    this.pollSub = undefined;
    this.trackSubs.forEach(s => s.unsubscribe());
    this.trackSubs = [];
  }

  // ─── Fast track-refresh loop (5 s) ──────────────────────────────────────────

  /**
   * Runs every TRACK_REFRESH_MS and incrementally refreshes backend tracks
   * for all currently-visible aircraft whose trackLastPointTimeUtc has
   * advanced since the last fetch.
   *
   * Uses ?since= to fetch only NEW points (typically 1–3 per cycle at 4 s
   * resolution), keeping bandwidth negligible.
   *
   * When new points arrive, pushBackendTrack() atomically replaces the
   * checkpoint chain so the animation starts using the updated curved path
   * on the very next animation frame.
   */
  private startFastTrackRefresh(): void {
    this.trackRefreshSub?.unsubscribe();

    this.trackRefreshSub = timer(TRACK_REFRESH_MS, TRACK_REFRESH_MS)
      .pipe(takeUntil(this._stopFastLoop$))
      .subscribe(() => {
        const nowMs  = Date.now();
        const icaos  = Array.from(this._currentIcaos);
        if (!icaos.length) return;

        let refreshCount = 0;
        let skipCount    = 0;

        for (const key of icaos) {
          const fresh = this._trackFreshness.get(key);
          if (!fresh) { skipCount++; continue; }

          // Anti-spam: never re-fetch the same aircraft more than once per 4 s
          // (matches the 4-second backend step resolution).
          if (nowMs - fresh.lastFetchMs < 4_000) { skipCount++; continue; }

          // Get current cached series to determine the since-point
          const series = this.interpolation.getBestTrackForDebug(key);
          const cachedLastMs = series?.lastWallMs ?? 0;

          // Skip if the server's last-point-time hasn't advanced beyond what
          // we already have (no new data available yet).
          if (fresh.lastPointTimeMs > 0 && cachedLastMs >= fresh.lastPointTimeMs) {
            skipCount++; continue;
          }

          refreshCount++;
          fresh.lastFetchMs = nowMs;

          // Since time: last point we have, minus a small overlap to avoid gaps
          const sinceMs = cachedLastMs > 0
            ? Math.max(cachedLastMs - 4_000, nowMs - 10 * 60 * 1000)
            : nowMs - 10 * 60 * 1000;

          const sinceDate = new Date(sinceMs);
          const toDate    = new Date(nowMs);
          const icao24    = key; // captured for closure

          this.api
            .getSmoothedInterpolatedTrackSince(icao24, sinceDate, toDate, 4, 'FollowLive')
            .pipe(
              catchError(() => of(null)),
              takeUntil(this._stopFastLoop$)
            )
            .subscribe(response => {
              if (!response?.points?.length) return;

              const tier: 'smoothInterpolated' | 'interpolated' =
                response.tier === 'SmoothedInterpolated'
                  ? 'smoothInterpolated' : 'interpolated';
              const quality = (response.quality as 'Poor' | 'Improving' | 'Good') ?? null;

              // pushBackendTrack() merges new points into the existing series
              // (it won't downgrade tier); the animation picks up new curved
              // points on the next getBestVisibleStates() call.
              this.interpolation.pushBackendTrack(icao24, response.points, tier, quality);

              const fresh2 = this._trackFreshness.get(icao24);
              if (fresh2) fresh2.lastFetchMs = Date.now();

              this.debug.info(
                `[Traffic/fast] ${icao24.toUpperCase()} +${response.points.length} pts ` +
                `tier=${tier}`
              );
            });
        }

        if (refreshCount > 0 || skipCount > 0) {
          this.debug.info(
            `[Traffic/fast] cycle: refreshed=${refreshCount} skipped=${skipCount}`
          );
        }
      });
  }
}

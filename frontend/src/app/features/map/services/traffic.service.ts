import { Injectable, inject, OnDestroy } from '@angular/core';
import { BehaviorSubject, Subscription, timer, of } from 'rxjs';
import { switchMap, catchError, finalize } from 'rxjs/operators';
import { ApiService } from '../../../core/services/api.service';
import { AircraftState } from '../../../core/models/traffic.models';
import { AircraftInterpolationService } from './aircraft-interpolation.service';
import { DebugPanelService } from '../../../core/services/debug-panel.service';
import { AirportService } from '../../../core/services/airport.service';
import { TrackSyncService } from './track-sync.service';

const POLL_INTERVAL_MS = 15_000;

/**
 * TrafficService — polls the DELAYED aircraft endpoint every 15 s.
 *
 * After each successful snapshot, fetches Tier 3 (smooth interpolated 4 s)
 * backend tracks for every visible airborne aircraft and pushes them into
 * AircraftInterpolationService so the animation uses the highest-quality
 * position data available (Tier 3 → Tier 2 → dead-reckoning fallback).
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
  /** Pending per-aircraft track fetch subscriptions, cancelled on next poll. */
  private trackSubs: Subscription[] = [];
  private _enabled = false;

  get enabled(): boolean { return this._enabled; }

  /** Start the 15-second polling loop (always delayed mode). */
  enable(): void {
    if (this._enabled) return;
    this._enabled = true;
    this.debug.info('[Traffic] enabled – delayed mode (≥60 s)');
    this.trackSync.startConformityChecker();
    this.startPolling();
  }

  /** Stop polling and clear the aircraft list. */
  disable(): void {
    this._enabled = false;
    this.stopPolling();
    this.trackSync.stopConformityChecker();
    this.aircraft$.next([]);
    this.interpolation.reset();
    this.debug.info('[Traffic] disabled');
  }

  /**
   * No-op — delay is always enabled.
   * Kept for backward-compatibility with any call sites that still reference it.
   */
  enableDelay():  void { /* always delayed */ }
  disableDelay(): void { /* always delayed — cannot switch to live */ }

  ngOnDestroy(): void { this.disable(); }

  // ─── Private ────────────────────────────────────────────────────────────────

  private startPolling(): void {
    this.stopPolling();

    this.pollSub = timer(0, POLL_INTERVAL_MS)
      .pipe(
        switchMap(() =>
          this.api.getTrafficDelayed().pipe(
            catchError(err => {
              console.error('[TrafficService] delayed poll error', err);
              return of(null);
            }),
            finalize(() => {
              // Increment after every poll attempt (success or error) so the
              // splash screen can count completed cycles reliably.
              this.pollCompletedCount$.next(this.pollCompletedCount$.value + 1);
            })
          )
        )
      )
      .subscribe(resp => {
        if (!resp?.aircraft) return;

        // Use Date.now() as the snapshot key so that each poll is strictly
        // newer than the previous one and is never rejected by pushSnapshot().
        // The checkpoint builder uses receivedAtMs internally for timing anyway.
        const nowMs = Date.now();
        const ageS  = ('capturedAtUtc' in (resp as any))
          ? ((nowMs - new Date((resp as any).capturedAtUtc).getTime()) / 1000).toFixed(1)
          : '?';

        this.debug.info(
          `[Traffic] snapshot – ${resp.aircraft.length} aircraft, server-age≈${ageS}s`
        );

        this.interpolation.pushSnapshot(nowMs, resp.aircraft);
        this.aircraft$.next(resp.aircraft);

        // ── Fetch backend tracks for all visible airborne aircraft ───────────
        // Cancel any pending track fetches from the previous poll cycle.
        this.trackSubs.forEach(s => s.unsubscribe());
        this.trackSubs = [];

        const airborne = resp.aircraft.filter(
          a => !a.onGround && a.latitude != null && a.longitude != null
        );

        // ── Notify TrackSyncService: check revision + auto-reload stale tracks ─
        // Done AFTER the normal poll so the interpolation service already has
        // the new snapshot; the sync service then detects revision changes and
        // reloads smoothed tracks that are now stale.
        const airborneIcaos = airborne.map(a => a.icao24);
        this.trackSync.handleSnapshot(airborneIcaos);

        // Use a 10-minute window so the interpolation service has a full
        // history of 4-second grid points to build the checkpoint chain from.
        // 10 min matches TRACK_HORIZON_MS in AircraftInterpolationService.
        const trackTo   = new Date(nowMs);
        const trackFrom = new Date(nowMs - 10 * 60 * 1000);

        // Per-poll counters — written inside each response callback and read
        // after all fetches have been dispatched (the setTimeout fires after
        // the current micro-task queue drains, giving responses time to arrive).
        let tier3Count = 0;
        let tier2Count = 0;
        let pendingCount = airborne.length;

        const logSummary = () => {
          this.debug.info(
            `[Traffic] tracks – T3(smooth)=${tier3Count} T2(interp)=${tier2Count} ` +
            `DR(no-track)=${airborne.length - tier3Count - tier2Count}`
          );
        };

        for (const ac of airborne) {
          // ── Always request Tier 3 (smooth) first.
          // The catchError only fires on an HTTP error (e.g. 404 / 500).
          // A Tier-3 success is NEVER downgraded to Tier-2 inside this chain;
          // the interpolation service also guards against that in pushBackendTrack.
          const sub = this.api
            .getSmoothedInterpolatedTrack(ac.icao24, trackFrom, trackTo, 4, 'FollowLive')
            .pipe(
              catchError(() =>
                // Tier 2 fallback — only reached when Tier 3 HTTP request failed.
                this.api.getInterpolatedTrack(ac.icao24, trackFrom, trackTo, 4, 'FollowLive').pipe(
                  catchError(() => of(null))
                )
              )
            )
            .subscribe(response => {
              if (response?.points?.length) {
                // Map the backend PositionTier string to the frontend enum.
                // 'SmoothedInterpolated' → 'smoothInterpolated'
                // anything else          → 'interpolated'
                const tier: 'smoothInterpolated' | 'interpolated' =
                  response.tier === 'SmoothedInterpolated'
                    ? 'smoothInterpolated'
                    : 'interpolated';

                const quality = (response.quality as 'Poor' | 'Improving' | 'Good') ?? null;

                if (tier === 'smoothInterpolated') tier3Count++;
                else                               tier2Count++;

                this.interpolation.pushBackendTrack(ac.icao24, response.points, tier, quality);
              }

              // Once all pending fetches have resolved, log the summary.
              if (--pendingCount === 0) logSummary();
            });

          this.trackSubs.push(sub);
        }

        // Safety-net: if airborne list was empty, log immediately.
        if (airborne.length === 0) {
          this.debug.info('[Traffic] tracks – no airborne aircraft');
        }
      });
  }

  private stopPolling(): void {
    this.pollSub?.unsubscribe();
    this.pollSub = undefined;
    this.trackSubs.forEach(s => s.unsubscribe());
    this.trackSubs = [];
  }
}

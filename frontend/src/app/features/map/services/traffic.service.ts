import { Injectable, inject, OnDestroy } from '@angular/core';
import { BehaviorSubject, Subscription, timer, of } from 'rxjs';
import { switchMap, catchError } from 'rxjs/operators';
import { ApiService } from '../../../core/services/api.service';
import { AircraftState } from '../../../core/models/traffic.models';
import { AircraftInterpolationService } from './aircraft-interpolation.service';
import { DebugPanelService } from '../../../core/services/debug-panel.service';
import { AirportService } from '../../../core/services/airport.service';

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

  /** Raw aircraft list from the last received snapshot (for count badge). */
  readonly aircraft$    = new BehaviorSubject<AircraftState[]>([]);
  /** Always true — exposed only for backward-compat with template bindings. */
  readonly delayedMode$ = new BehaviorSubject<boolean>(true);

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
    this.startPolling();
  }

  /** Stop polling and clear the aircraft list. */
  disable(): void {
    this._enabled = false;
    this.stopPolling();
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

        // Use a 5-minute window so the interpolation service has a full
        // history of 4-second grid points to build the checkpoint chain from.
        const trackTo   = new Date(nowMs);
        const trackFrom = new Date(nowMs - 5 * 60 * 1000);

        let tier3Count = 0;
        let tier2Count = 0;

        for (const ac of airborne) {
          // Try Tier 3 first; fall back to Tier 2 on error.
          const sub = this.api
            .getSmoothedInterpolatedTrack(ac.icao24, trackFrom, trackTo, 4)
            .pipe(
              catchError(() =>
                // Tier 2 fallback
                this.api.getInterpolatedTrack(ac.icao24, trackFrom, trackTo, 4).pipe(
                  catchError(() => of(null))
                )
              )
            )
            .subscribe(response => {
              if (!response?.points?.length) return;

              const tier = response.tier === 'SmoothedInterpolated'
                ? 'smoothInterpolated'
                : 'interpolated';

              const quality = (response.quality as 'Poor' | 'Improving' | 'Good') ?? null;

              if (tier === 'smoothInterpolated') tier3Count++;
              else tier2Count++;

              this.interpolation.pushBackendTrack(ac.icao24, response.points, tier, quality);
            });

          this.trackSubs.push(sub);
        }

        // Log track fetch summary after a short delay (allow fetches to complete)
        setTimeout(() => {
          this.debug.info(
            `[Traffic] tracks – T3=${tier3Count} T2=${tier2Count} ` +
            `DR=${airborne.length - tier3Count - tier2Count}`
          );
        }, 3_000);
      });
  }

  private stopPolling(): void {
    this.pollSub?.unsubscribe();
    this.pollSub = undefined;
    this.trackSubs.forEach(s => s.unsubscribe());
    this.trackSubs = [];
  }
}

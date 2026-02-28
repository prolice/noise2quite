import { Injectable, inject, OnDestroy } from '@angular/core';
import { BehaviorSubject, Subscription, timer } from 'rxjs';
import { switchMap, catchError } from 'rxjs/operators';
import { of } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { AircraftState } from '../../../core/models/traffic.models';
import { AircraftInterpolationService } from './aircraft-interpolation.service';
import { DebugPanelService } from '../../../core/services/debug-panel.service';
import { AirportService } from '../../../core/services/airport.service';

const POLL_INTERVAL_MS = 15_000;

/**
 * TrafficService — polls the DELAYED aircraft endpoint every 15 s.
 *
 * Live mode is intentionally removed.  All data is served from the backend
 * ring-buffer which guarantees ≥ 60 s of delay from ADS-B real-time.
 *
 * The snapshot timestamp passed to pushSnapshot() is always Date.now() so
 * consecutive calls are strictly increasing and none are ever rejected.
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
      });
  }

  private stopPolling(): void {
    this.pollSub?.unsubscribe();
    this.pollSub = undefined;
  }
}

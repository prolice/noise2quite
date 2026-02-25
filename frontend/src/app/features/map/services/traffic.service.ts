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
 * TrafficService – polls aircraft traffic every 15 s and feeds every
 * received snapshot into AircraftInterpolationService.
 *
 * Both live and delayed modes use the fixed EBCI monitoring bbox so we only
 * ever request aircraft that are relevant to the application area.
 *
 * Two modes:
 *   • Live    – GET /api/traffic  with the fixed MONITORING_BBOX.
 *   • Delayed – GET /api/traffic/delayed  (backend buffer, same bbox).
 */
@Injectable({ providedIn: 'root' })
export class TrafficService implements OnDestroy {

  private readonly api           = inject(ApiService);
  private readonly interpolation = inject(AircraftInterpolationService);
  private readonly debug         = inject(DebugPanelService);
  private readonly airportSvc    = inject(AirportService);

  /** Raw aircraft list from the last received snapshot (kept for count display). */
  readonly aircraft$    = new BehaviorSubject<AircraftState[]>([]);
  readonly delayedMode$ = new BehaviorSubject<boolean>(false);

  private pollSub?: Subscription;
  private _enabled = false;
  private _delayed = false;

  // ─── Public API ─────────────────────────────────────────────────────────────


  get enabled(): boolean { return this._enabled; }

  /** Start the 15-second polling loop. */
  enable(): void {
    if (this._enabled) return;
    this._enabled = true;
    this.debug.info('[Traffic] enabled – live mode');
    this.startPolling();
  }

  /** Stop polling and clear the aircraft list. */
  disable(): void {
    this._enabled = false;
    this._delayed = false;
    this.delayedMode$.next(false);
    this.stopPolling();
    this.aircraft$.next([]);
    this.interpolation.setDelayedMode(false);
    this.interpolation.reset();
    this.debug.info('[Traffic] disabled');
  }

  /** Activate the 30-second delay mode. Traffic must already be enabled. */
  enableDelay(): void {
    if (!this._enabled || this._delayed) return;
    this._delayed = true;
    this.delayedMode$.next(true);
    this.interpolation.setDelayedMode(true);
    this.interpolation.reset();
    this.debug.info('[Traffic] switched → delayed mode (−30 s)');
    this.startPolling();
  }

  /** Switch back to live mode. */
  disableDelay(): void {
    if (!this._delayed) return;
    this._delayed = false;
    this.delayedMode$.next(false);
    this.interpolation.setDelayedMode(false);
    this.interpolation.reset();
    this.debug.info('[Traffic] switched → live mode');
    this.startPolling();
  }

  ngOnDestroy(): void {
    this.disable();
  }

  // ─── Private ────────────────────────────────────────────────────────────────

  private startPolling(): void {
    this.stopPolling();

    this.pollSub = timer(0, POLL_INTERVAL_MS)
      .pipe(
        switchMap(() => {
          if (this._delayed) {
            // Delayed mode – backend buffer covers the same fixed bbox
            return this.api.getTrafficDelayed().pipe(
              catchError(err => { console.error('[TrafficService] delayed poll error', err); return of(null); })
            );
          } else {
            // Live mode – use the active airport's dynamic bounding box.
            const bb = this.airportSvc.bbox();
            return this.api.getTraffic(bb.lamin, bb.lomin, bb.lamax, bb.lomax)
              .pipe(catchError(err => { console.error('[TrafficService] live poll error', err); return of(null); }));
          }
        })
      )
      .subscribe(resp => {
        if (!resp?.aircraft) return;

        // For interpolation we need two timestamps that are ~15 s apart and
        // represent the real wall-clock time the data is valid for.
        //
        // • Live mode  → use Date.now() (the moment we received the response).
        //   OpenSky's own `timestamp` field is the state time on their side,
        //   which can be identical across polls and breaks the alpha formula.
        //
        // • Delayed mode → use capturedAtUtc from the buffer, which already
        //   carries the real server-side capture time 15 s apart.
        const snapshotMs = (this._delayed && 'capturedAtUtc' in resp)
          ? new Date((resp as any).capturedAtUtc).getTime()
          : Date.now();

        const ageS = ((Date.now() - snapshotMs) / 1000).toFixed(1);
        const mode = this._delayed ? 'delayed' : 'live';
        this.debug.info(
          `[Traffic] snapshot (${mode}) – ${resp.aircraft.length} aircraft, age=${ageS}s`
        );

        this.interpolation.pushSnapshot(snapshotMs, resp.aircraft);
        this.aircraft$.next(resp.aircraft);
      });
  }

  private stopPolling(): void {
    this.pollSub?.unsubscribe();
    this.pollSub = undefined;
  }
}

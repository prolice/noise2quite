import { Injectable, inject, signal } from '@angular/core';
import { ApiService } from './api.service';
import { NoiseDebugResult, VisibleAircraftPosition } from '../models/geo-json.models';
import { PointProperties } from '../models/geo-json.models';
import { InterpolatedAircraft } from '../../features/map/services/aircraft-interpolation.service';
import { catchError, of } from 'rxjs';

/**
 * NoiseDebugService
 *
 * Manages the "noise trace" debug mode:
 *  • Holds the selected aircraft + selected VNP.
 *  • When both are set, fires a call to POST /api/points/noise/debug.
 *  • The result is exposed via the `result` signal so the debug panel can
 *    render the step-by-step breakdown.
 *
 * Activation: set active = true (called by MapComponent when debug is on).
 * Deactivation: clear() resets all selections.
 */
@Injectable({ providedIn: 'root' })
export class NoiseDebugService {
  private readonly api = inject(ApiService);

  /** Whether noise-trace mode is enabled (sub-mode of the main debug panel). */
  readonly active = signal(false);

  /** Currently selected aircraft (set on aircraft marker click). */
  readonly selectedAircraft = signal<InterpolatedAircraft | null>(null);

  /** Currently selected VNP (set on VNP marker click). */
  readonly selectedVnp = signal<PointProperties | null>(null);

  /** Latest step-by-step result from the backend. */
  readonly result = signal<NoiseDebugResult | null>(null);

  /** True while a backend call is in flight. */
  readonly loading = signal(false);

  /** Error from the last call, if any. */
  readonly error = signal<string | null>(null);

  // ── Public API ────────────────────────────────────────────────────────────

  enable():  void { this.active.set(true); }
  disable(): void { this.active.set(false); this.clear(); }

  clear(): void {
    this.selectedAircraft.set(null);
    this.selectedVnp.set(null);
    this.result.set(null);
    this.error.set(null);
  }

  selectAircraft(a: InterpolatedAircraft): void {
    this.selectedAircraft.set(a);
    this.error.set(null);
    this._tryCompute();
  }

  selectVnp(p: PointProperties): void {
    this.selectedVnp.set(p);
    this.error.set(null);
    this._tryCompute();
  }

  /** Re-run with the current aircraft position (called on every animation tick if both selected). */
  refresh(a: InterpolatedAircraft): void {
    if (!this.active()) return;
    const vnp = this.selectedVnp();
    if (!vnp) return;
    // Update aircraft with the latest interpolated position
    this.selectedAircraft.set(a);
    this._doCompute(a, vnp);
  }

  // ── Private ───────────────────────────────────────────────────────────────

  private _tryCompute(): void {
    const a = this.selectedAircraft();
    const p = this.selectedVnp();
    if (!a || !p) return;
    this._doCompute(a, p);
  }

  private _doCompute(a: InterpolatedAircraft, p: PointProperties): void {
    this.loading.set(true);
    const pos: VisibleAircraftPosition = {
      icao24:       a.icao24,
      callsign:     a.callsign,
      latitude:     a.lat,
      longitude:    a.lon,
      baroAltitude: a.baroAltitude,
      trueTrack:    a.heading,
      velocity:     a.velocity,
      onGround:     false,
      verticalRate: a.verticalRate ?? null,
    };

    this.api.computeNoiseDebug({ aircraft: pos, pointId: p.id }).pipe(
      catchError(err => {
        this.error.set(err?.error?.title ?? err?.message ?? 'Debug trace failed');
        this.loading.set(false);
        return of(null);
      })
    ).subscribe(res => {
      if (res) {
        this.result.set(res);
        this.error.set(null);
      }
      this.loading.set(false);
    });
  }
}


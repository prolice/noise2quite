import { Injectable, signal } from '@angular/core';
import {
  FootprintDebugState,
  makeInitialFootprintDebugState,
} from '../models/footprint-debug.models';

/**
 * FootprintDebugService
 *
 * Centralised store for live debug stats about the noise footprint overlay.
 *
 * Design: uses an Angular signal so the debug panel can read it efficiently
 * in OnPush components/templates without requiring async pipes.
 *
 * Updated exclusively by NoiseFootprintLayerService (which manages both the
 * HTTP lifecycle and the Leaflet rendering).
 */
@Injectable({ providedIn: 'root' })
export class FootprintDebugService {

  /** Full live state — Angular signal, readable in any template. */
  readonly state = signal<FootprintDebugState>(makeInitialFootprintDebugState());

  /**
   * Partial-patch helper: merge fields into the current state without
   * requiring callers to spread the whole object.
   */
  patch(partial: Partial<FootprintDebugState>): void {
    this.state.update(s => ({ ...s, ...partial }));
  }

  /** Hard reset to the initial state (e.g. on detach). */
  reset(): void {
    this.state.set(makeInitialFootprintDebugState());
  }
}


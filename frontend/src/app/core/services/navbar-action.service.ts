import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';

/**
 * NavbarActionService — lightweight pub/sub bridge between the shared
 * NavbarComponent and the MapComponent.
 *
 * The navbar emits actions (openSensors, openLayers, openSettings);
 * the map component subscribes and calls the corresponding methods.
 * Works even when map is lazy-loaded because both inject the same
 * root-provided singleton.
 */
@Injectable({ providedIn: 'root' })
export class NavbarActionService {
  readonly openSensors$ = new Subject<void>();
  readonly openLayers$  = new Subject<void>();
  readonly openSettings$ = new Subject<void>();

  openSensors(): void  { this.openSensors$.next(); }
  openLayers(): void   { this.openLayers$.next(); }
  openSettings(): void { this.openSettings$.next(); }
}


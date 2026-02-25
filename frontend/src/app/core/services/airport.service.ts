import { Injectable, inject, signal, computed } from '@angular/core';
import { Observable, Subject, catchError, of } from 'rxjs';
import { ApiService } from './api.service';
import { ActiveAirportDto, AirportDto } from '../models/airport.models';

/**
 * AirportService – single source of truth for the active airport on the frontend.
 *
 * Responsibilities:
 *  • Holds the active airport signal (bbox, lat/lon, icao, vnpCount…).
 *  • Exposes a search method used by the topbar dropdown.
 *  • Notifies subscribers when the active airport changes so the map can
 *    fly-to the new centre and reload VNPs.
 */
@Injectable({ providedIn: 'root' })
export class AirportService {
  private readonly api = inject(ApiService);

  // ── Active airport state ──────────────────────────────────────────────────
  /** Default matches EBCI hard-coded values used before the backend responds. */
  private readonly _active = signal<ActiveAirportDto>({
    icao:       'EBCI',
    name:       'Brussels South Charleroi Airport',
    city:       'Charleroi',
    country:    'Belgium',
    lat:        50.4592,
    lon:        4.4525,
    radiusKm:   70,
    lamin:      49.8302,
    lomin:       2.9163,
    lamax:      51.0884,
    lomax:       5.9887,
    hasVnpFile: true,
    vnpCount:   0,
    timezone:   'Europe/Brussels',
  });

  readonly active = this._active.asReadonly();

  /** Fires each time the active airport changes (for map fly-to + VNP reload). */
  readonly airportChanged$ = new Subject<ActiveAirportDto>();

  // ── Derived convenience signals ───────────────────────────────────────────
  readonly bbox = computed(() => {
    const a = this._active();
    return { lamin: a.lamin, lomin: a.lomin, lamax: a.lamax, lomax: a.lomax };
  });

  readonly centre = computed(() => {
    const a = this._active();
    return { lat: a.lat, lon: a.lon };
  });

  // ── Init ──────────────────────────────────────────────────────────────────

  /** Call once from the map component to sync with the backend default. */
  loadActive(): void {
    this.api.getActiveAirport().pipe(
      catchError(() => of(null))
    ).subscribe(dto => {
      if (dto) this._active.set(dto);
    });
  }

  // ── Airport switching ─────────────────────────────────────────────────────

  /**
   * Tells the backend to switch the active airport, then updates local state
   * and notifies the map component via airportChanged$.
   */
  switchAirport(icao: string, radiusKm = 70): Observable<ActiveAirportDto> {
    return this.api.setActiveAirport({ icao, radiusKm }).pipe(
      catchError(err => {
        console.error('[AirportService] switchAirport error', err);
        throw err;
      })
    );
  }

  /** Update local state after a successful switch (called by the map component). */
  applyActive(dto: ActiveAirportDto): void {
    this._active.set(dto);
    this.airportChanged$.next(dto);
  }

  // ── Search ────────────────────────────────────────────────────────────────

  search(query: string): Observable<AirportDto[]> {
    if (!query || query.trim().length < 2) return of([]);
    return this.api.searchAirports(query.trim(), 10).pipe(
      catchError(() => of([]))
    );
  }
}



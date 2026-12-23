import { Injectable, inject } from '@angular/core';
import { Observable, forkJoin, of } from 'rxjs';
import { map, tap, catchError } from 'rxjs/operators';
import { ApiService } from '../../../core/services/api.service';
import { NoiseDataResponse } from '../../../core/models/noise.models';
import { AircraftTypeResponse } from '../../../core/models/aircraft.models';

/**
 * Fetches and caches enriched aircraft type data (registry, noise certification and route).
 * Uses GET /api/aircraft/{icao24}/enrich for the richest possible resolution.
 * Falls back to GET /api/aircraft/noise/{type} when icao24 is not available.
 * One HTTP request per distinct key per app session.
 */
@Injectable({ providedIn: 'root' })
export class AircraftNoiseService {
  private readonly api = inject(ApiService);

  /** icao24 → full enrichment response cache. */
  private readonly enrichCache = new Map<string, AircraftTypeResponse | null>();
  /** typeKey → noise-only cache (fallback path). */
  private readonly noiseCache  = new Map<string, NoiseDataResponse | null>();

  /**
   * Returns enriched aircraft type info (registry, noise and route) for an icao24 + optional type hint.
   * Emits null on error or when no data is found.
   */
  getEnriched(
    icao24:    string,
    typeHint?: string | null,
    callsign?: string | null
  ): Observable<AircraftTypeResponse | null> {
    const key = `${icao24}|${typeHint ?? ''}|${callsign ?? ''}`.toLowerCase();

    if (this.enrichCache.has(key)) return of(this.enrichCache.get(key) ?? null);

    return this.api.getAircraftEnrich(
      icao24,
      typeHint  ?? undefined,
      callsign  ?? undefined
    ).pipe(
      tap(data => this.enrichCache.set(key, data)),
      catchError(() => {
        this.enrichCache.set(key, null);
        return of(null);
      })
    );
  }

  /** The same for a past flight, with the route it had that day. */
  getEnrichedPast(icao24: string, startUtc: number, typeHint?: string | null): Observable<AircraftTypeResponse | null> {
    const key = `${icao24}|${typeHint ?? ''}|@${startUtc}`.toLowerCase();
    if (this.enrichCache.has(key)) return of(this.enrichCache.get(key) ?? null);

    return forkJoin({
      card:  this.api.getAircraftEnrich(icao24, typeHint ?? undefined, undefined, false),
      route: this.api.getHistoryRoute(icao24, startUtc).pipe(catchError(() => of(null))),
    }).pipe(
      map(({ card, route }) => ({ ...card, flightRoute: route })),
      tap(data => this.enrichCache.set(key, data)),
      catchError(() => of(null)),
    );
  }

  /**
   * Legacy: returns noise-only data for a plain aircraft type string.
   * Used as fallback when icao24 is not available.
   */
  getNoise(aircraftType: string | null | undefined): Observable<NoiseDataResponse | null> {
    if (!aircraftType?.trim()) return of(null);
    const key = aircraftType.trim().toLowerCase();
    if (this.noiseCache.has(key)) return of(this.noiseCache.get(key) ?? null);

    return this.api.getAircraftNoise(aircraftType.trim()).pipe(
      tap(data => this.noiseCache.set(key, data)),
      catchError(() => { this.noiseCache.set(key, null); return of(null); })
    );
  }
}

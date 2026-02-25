import { Injectable, inject } from '@angular/core';
import { Observable, of } from 'rxjs';
import { tap, catchError } from 'rxjs/operators';
import { ApiService } from '../../../core/services/api.service';
import { NoiseDataResponse } from '../../../core/models/noise.models';
import { AircraftTypeResponse } from '../../../core/models/wikidata.models';

/**
 * Fetches and caches enriched aircraft type data (Wikidata + noise certification).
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
   * Returns enriched aircraft type info (Wikidata + noise) for an icao24 + optional type hint.
   * Emits null on error or when no data is found.
   */
  getEnriched(
    icao24:        string,
    typeHint?:     string | null,
    callsign?:     string | null,
    originCountry?: string | null
  ): Observable<AircraftTypeResponse | null> {
    const key = `${icao24}|${typeHint ?? ''}|${callsign ?? ''}`.toLowerCase();

    if (this.enrichCache.has(key)) return of(this.enrichCache.get(key) ?? null);

    return this.api.getAircraftEnrich(
      icao24,
      typeHint  ?? undefined,
      callsign  ?? undefined,
      originCountry ?? undefined
    ).pipe(
      tap(data => this.enrichCache.set(key, data)),
      catchError(() => {
        this.enrichCache.set(key, null);
        return of(null);
      })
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

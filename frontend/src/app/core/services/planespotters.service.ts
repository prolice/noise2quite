import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, of } from 'rxjs';
import { map, catchError } from 'rxjs/operators';
import { PlanePhoto } from '../models/plane-photo.models';
import { environment } from '../../../environments/environment';

/**
 * PlanespottersService
 *
 * Fetches aircraft photos via the backend proxy endpoint:
 *   GET /api/aircraft/{icao24}/photo
 *
 * The backend calls Planespotters server-side, handles caching, and avoids
 * any CORS or rate-limit issues in the browser.
 * Results are also cached client-side so repeated popups are instant.
 */
@Injectable({ providedIn: 'root' })
export class PlanespottersService {

  private readonly http = inject(HttpClient);
  private readonly base = environment.apiBaseUrl;

  /** icao24 (uppercase) → resolved photo or null (null = confirmed no photo). */
  private readonly cache = new Map<string, PlanePhoto | null>();

  /**
   * Returns an observable that emits the photo for the given ICAO24,
   * or null if none is available (404) or the request fails.
   */
  getPhoto(icao24: string): Observable<PlanePhoto | null> {
    const key = icao24.toUpperCase();

    if (this.cache.has(key)) {
      return of(this.cache.get(key) ?? null);
    }

    return this.http
      .get<PlanePhoto>(`${this.base}/api/aircraft/${key}/photo`)
      .pipe(
        map(photo => {
          this.cache.set(key, photo);
          return photo;
        }),
        catchError(() => {
          // 404 = no photo found, network error = treat same way
          this.cache.set(key, null);
          return of(null);
        })
      );
  }

  /** Remove a cached entry to force a fresh fetch on next open. */
  invalidate(icao24: string): void {
    this.cache.delete(icao24.toUpperCase());
  }
}

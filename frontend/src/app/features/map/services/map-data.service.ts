import { Injectable, inject } from '@angular/core';
import { Observable, ReplaySubject, tap } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { NoiseMeasurementCollection, NoiseMeasurementFeature } from '../../../core/models/geo-json.models';

@Injectable({ providedIn: 'root' })
export class MapDataService {
  private readonly api = inject(ApiService);

  /** Cache of features by id, populated when points$ emits. */
  private _featuresById = new Map<string, NoiseMeasurementFeature>();

  /**
   * ReplaySubject(1) acts as the multicasting bus for point data.
   * Any subscriber always gets the latest emission immediately.
   * Call reload() to push a fresh fetch into it.
   */
  private readonly _points$ = new ReplaySubject<NoiseMeasurementCollection>(1);
  readonly points$: Observable<NoiseMeasurementCollection> = this._points$.asObservable();

  constructor() {
    // Initial load on startup
    this.fetch().subscribe();
  }

  /**
   * Forces a fresh GET /api/points request.
   * Use this after an airport switch so the new airport's VNPs are loaded.
   */
  reload(): void {
    this.fetch().subscribe();
  }

  getFeatureById(id: string): NoiseMeasurementFeature | undefined {
    return this._featuresById.get(id);
  }

  private fetch(): Observable<NoiseMeasurementCollection> {
    return this.api.getPoints().pipe(
      tap(col => {
        this._featuresById.clear();
        col.features.forEach(f => this._featuresById.set(f.properties.id, f));
        this._points$.next(col);
      })
    );
  }
}


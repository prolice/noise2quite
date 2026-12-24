import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { Observable, ReplaySubject, Subject, defer, retry, startWith, switchMap, tap, timer } from 'rxjs';
import { retryDelayMs } from '../../../core/services/retry-delay';
import { waitForServer } from '../../../core/services/server-wait';
import { AuthService } from '../../../core/auth/auth.service';
import { ApiService } from '../../../core/services/api.service';
import { NoiseMeasurementCollection, NoiseMeasurementFeature } from '../../../core/models/geo-json.models';

@Injectable({ providedIn: 'root' })
export class MapDataService {
  private readonly api  = inject(ApiService);
  private readonly auth = inject(AuthService);

  /** Cache of features by id, populated when points$ emits. */
  private _featuresById = new Map<string, NoiseMeasurementFeature>();

  /**
   * ReplaySubject(1) acts as the multicasting bus for point data.
   * Any subscriber always gets the latest emission immediately.
   * Call reload() to push a fresh fetch into it.
   */
  private readonly _points$ = new ReplaySubject<NoiseMeasurementCollection>(1);
  readonly points$: Observable<NoiseMeasurementCollection> = this._points$.asObservable();

  /** True from a failed read until the next one that succeeds. */
  readonly failed = signal(false);

  private readonly _load$ = new Subject<void>();

  constructor() {
    // Private points are those of one person: gone at once when somebody else, or nobody, is signed in.
    const person = computed(() => this.auth.currentUser()?.id ?? null);
    let known = untracked(person);
    effect(() => {
      const now = person();
      if (now === known) return;
      known = now;
      untracked(() => {
        this._featuresById.clear();
        this._points$.next({ type: 'FeatureCollection', features: [] });
        this.reload();
      });
    });
    // The latest demand replaces the one before, its retries included.
    this._load$.pipe(startWith(undefined), switchMap(() => this.fetch())).subscribe();
  }

  /**
   * Forces a fresh GET /api/points request.
   * Use this after an airport switch so the new airport's VNPs are loaded.
   */
  reload(): void {
    this._load$.next();
  }

  getFeatureById(id: string): NoiseMeasurementFeature | undefined {
    return this._featuresById.get(id);
  }

  private fetch(): Observable<NoiseMeasurementCollection> {
    return defer(() => this.api.getPoints().pipe(waitForServer(() => undefined))).pipe(
      tap({ error: () => this.failed.set(true) }),
      retry({ delay: (_, failures) => timer(retryDelayMs(failures)) }),
      tap(col => {
        this.failed.set(false);
        this._featuresById.clear();
        col.features.forEach(f => this._featuresById.set(f.properties.id, f));
        this._points$.next(col);
      })
    );
  }
}


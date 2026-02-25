import { Injectable, inject, OnDestroy } from '@angular/core';
import { BehaviorSubject, interval, Subscription, switchMap, startWith, catchError, of } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { PointNoiseResponse } from '../../../core/models/geo-json.models';

/**
 * Polls GET /api/points/noise every 15 seconds and exposes a map of
 * pointId → PointNoiseResponse for the map component to consume.
 *
 * The noise computation on the backend runs in sync with the traffic poller
 * (also every 15 s) so polling at the same cadence keeps data fresh without
 * over-fetching.
 */
@Injectable({ providedIn: 'root' })
export class NoisePointPollingService implements OnDestroy {
  private readonly api = inject(ApiService);

  private readonly _data = new BehaviorSubject<Map<string, PointNoiseResponse>>(new Map());

  /** Live map of pointId → latest noise response. Emits on every successful poll. */
  readonly data$ = this._data.asObservable();

  private _sub: Subscription | null = null;

  /** Call once to start polling (idempotent). */
  start(): void {
    if (this._sub) return;
    this._sub = interval(15_000).pipe(
      startWith(0),
      switchMap(() =>
        this.api.getAllPointsNoise().pipe(
          catchError(() => of([] as PointNoiseResponse[]))
        )
      )
    ).subscribe(list => {
      const map = new Map<string, PointNoiseResponse>();
      list.forEach(r => map.set(r.pointId, r));
      this._data.next(map);
    });
  }

  stop(): void {
    this._sub?.unsubscribe();
    this._sub = null;
  }

  ngOnDestroy(): void { this.stop(); }

  /** Synchronous snapshot for the current value. */
  getLatest(pointId: string): PointNoiseResponse | undefined {
    return this._data.value.get(pointId);
  }
}


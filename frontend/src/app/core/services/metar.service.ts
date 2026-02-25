import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../environments/environment';
import { MetarObservation } from '../models/metar.models';

const POLL_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes

@Injectable({ providedIn: 'root' })
export class MetarService {
  private readonly http = inject(HttpClient);
  private readonly base = environment.apiBaseUrl;

  /** Latest METAR observation (null until first successful fetch). */
  readonly current = signal<MetarObservation | null>(null);
  /** True while a fetch is in progress. */
  readonly loading = signal(false);
  /** ISO timestamp of the last successful fetch. */
  readonly lastFetchedAt = signal<Date | null>(null);

  private _timer: ReturnType<typeof setInterval> | null = null;

  /** Start the 15-minute background polling loop and fetch immediately. */
  start(): void {
    if (this._timer) return; // already running
    this.fetch();
    this._timer = setInterval(() => this.fetch(), POLL_INTERVAL_MS);
  }

  stop(): void {
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
  }

  /** Force an immediate refresh (e.g. after airport switch). Clears stale data first. */
  refresh(): void {
    this.current.set(null);   // clear stale data so HUD shows loading state
    this.fetch();
  }

  private fetch(): void {
    this.loading.set(true);
    this.http.get<MetarObservation>(`${this.base}/api/metar`).subscribe({
      next: obs => {
        this.current.set(obs);
        this.lastFetchedAt.set(new Date());
        this.loading.set(false);
      },
      error: () => {
        // Keep the stale value; just clear loading
        this.loading.set(false);
      },
    });
  }
}


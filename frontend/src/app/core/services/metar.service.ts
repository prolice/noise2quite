import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Subscription } from 'rxjs';
import { environment } from '../../../environments/environment';
import { MetarObservation } from '../models/metar.models';

const POLL_INTERVAL_MS = 5 * 60 * 1000;    // the server has a new report every 30 min or so
const RETRY_MS         = 60 * 1000;        // nothing to show, or no answer
const MAX_AGE_MS       = 90 * 60 * 1000;   // same limit as the server

@Injectable({ providedIn: 'root' })
export class MetarService {
  private readonly http = inject(HttpClient);
  private readonly base = environment.apiBaseUrl;

  /** Latest METAR observation (null until first successful fetch). */
  readonly current = signal<MetarObservation | null>(null);
  /** True while a fetch is in progress. */
  readonly loading = signal(false);

  private _running = false;
  private _timer?: ReturnType<typeof setTimeout>;
  private _request?: Subscription;

  /** Reads now, then again and again until stop(). */
  start(): void {
    if (this._running) return;
    this._running = true;
    this.fetch();
  }

  stop(): void {
    this._running = false;
    clearTimeout(this._timer);
    this._request?.unsubscribe();
    this.loading.set(false);
  }

  /** Force an immediate refresh (e.g. after airport switch). Clears stale data first. */
  refresh(): void {
    this.current.set(null);   // clear stale data so HUD shows loading state
    this.fetch();
  }

  private fetch(): void {
    clearTimeout(this._timer);
    this._request?.unsubscribe();
    this.loading.set(true);
    // 204: the server has no recent report.
    this._request = this.http.get<MetarObservation | null>(`${this.base}/api/metar`).subscribe({
      next: obs => {
        this.current.set(obs);
        this.done(obs ? POLL_INTERVAL_MS : RETRY_MS);
      },
      error: () => {
        const shown = this.current();
        if (shown && Date.now() - Date.parse(shown.observedAtUtc) > MAX_AGE_MS) this.current.set(null);
        this.done(RETRY_MS);
      },
    });
  }

  private done(nextInMs: number): void {
    this.loading.set(false);
    if (this._running) this._timer = setTimeout(() => this.fetch(), nextInMs);
  }
}


import { Injectable, inject, signal, OnDestroy } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../../environments/environment';

export interface LastPollDetails {
  pollUtc:            string;
  rawAircraftCount:   number;
  validAirborneCount: number;   // -1 = not yet enriched
  outlierCount:       number;   // -1 = not yet enriched
  onGroundCount:      number;
  rateLimitAtPoll:    number;
  bbox: { lamin: number; lomin: number; lamax: number; lomax: number };
}

export interface TrafficStats {
  rateLimitRemaining:      number;   // -1 = unknown
  isRateLimited:           boolean;
  rateLimitRetryAfterUtc:  string | null;
  retryAfterSeconds:       number;
  lastPollUtc:             string | null;
  lastAircraftCount:       number;
  totalPollCount:          number;
  trackedAircraftCount:    number;
  totalCachedPositions:    number;
  bufferDepth:             number;
  serverUtc:               string;
  lastPoll:                LastPollDetails | null;
}

const STATS_POLL_MS = 10_000; // refresh every 10 s

@Injectable({ providedIn: 'root' })
export class TrafficStatsService implements OnDestroy {
  private readonly http = inject(HttpClient);
  private _timer?: ReturnType<typeof setInterval>;

  readonly stats   = signal<TrafficStats | null>(null);
  readonly error   = signal<string | null>(null);

  /** Start polling the stats endpoint (idempotent). */
  start(): void {
    if (this._timer) return;
    this.fetch();
    this._timer = setInterval(() => this.fetch(), STATS_POLL_MS);
  }

  /** Stop polling. */
  stop(): void {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = undefined;
    }
  }

  ngOnDestroy(): void { this.stop(); }

  private fetch(): void {
    if (document.hidden) return;
    this.http.get<TrafficStats>(`${environment.apiBaseUrl}/api/traffic/stats`)
      .subscribe({
        next:  s  => { this.stats.set(s); this.error.set(null); },
        error: e  => { this.error.set(e?.message ?? 'Stats unavailable'); },
      });
  }
}




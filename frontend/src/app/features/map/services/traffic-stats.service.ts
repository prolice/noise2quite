import { Injectable, inject, signal, OnDestroy } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../../environments/environment';

export interface LastPollDetails {
  source:             string;   // "OpenSky" or "adsb.lol"
  pollUtc:            string;
  rawAircraftCount:   number;
  validAirborneCount: number;   // -1 = not yet enriched
  outlierCount:       number;   // -1 = not yet enriched
  onGroundCount:      number;
  bbox: { lamin: number; lomin: number; lamax: number; lomax: number };
}

/** OpenSky counts the positions and the details of a flight apart. */
export interface OpenSkyQuota {
  remaining:       number;          // -1 = not known yet
  limitedUntilUtc: string | null;   // no request before
}

export interface TrafficStats {
  /** OpenSky credits per day, for each of the two quotas below. */
  dailyCredits:            number;
  statesQuota:             OpenSkyQuota;
  flightsQuota:            OpenSkyQuota;
  /** adsb.lol: it only says when it refuses, never what is left. */
  backupQuota:             OpenSkyQuota;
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




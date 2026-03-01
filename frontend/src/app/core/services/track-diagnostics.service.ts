import { Injectable, inject, signal, computed } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { catchError, of } from 'rxjs';
import { environment } from '../../../environments/environment';
import { TrackDiagnosticsDto, GlobalTrackStatsDto, PointsDiagnosticsDto } from '../models/track-diagnostics.models';

/**
 * TrackDiagnosticsService
 *
 * Fetches track-pipeline diagnostics from the debug endpoints:
 *   GET /api/debug/aircraft/{icao24}/track-diagnostics
 *   GET /api/debug/tracks/stats?windowSec=600
 *   GET /api/debug/aircraft/{icao24}/points-diagnostics
 *
 * These endpoints are only available in Development (backend gates them).
 * In Production the HTTP calls return 404 and the signals stay null.
 */
@Injectable({ providedIn: 'root' })
export class TrackDiagnosticsService {

  private readonly http = inject(HttpClient);
  private readonly base = environment.apiBaseUrl;

  // ── Reactive state ─────────────────────────────────────────────────────────

  readonly aircraftDiag    = signal<TrackDiagnosticsDto | null>(null);
  readonly aircraftLoading = signal(false);
  readonly aircraftError   = signal<string | null>(null);

  readonly globalStats   = signal<GlobalTrackStatsDto | null>(null);
  readonly globalLoading = signal(false);

  /** Points provenance + divergence for the selected aircraft. */
  readonly pointsDiag        = signal<PointsDiagnosticsDto | null>(null);
  readonly pointsDiagLoading = signal(false);
  readonly pointsDiagError   = signal<string | null>(null);

  readonly tierClass = computed(() => {
    const t = this.aircraftDiag()?.tierChosen;
    return t === 3 ? 'td__tier--t3' : t === 2 ? 'td__tier--t2' : 'td__tier--t1';
  });

  // ── Public API ─────────────────────────────────────────────────────────────

  loadAircraftDiag(icao24: string): void {
    if (!icao24) { this.aircraftDiag.set(null); return; }

    this.aircraftLoading.set(true);
    this.aircraftError.set(null);

    this.http
      .get<TrackDiagnosticsDto>(
        `${this.base}/api/debug/aircraft/${encodeURIComponent(icao24.toLowerCase())}/track-diagnostics`
      )
      .pipe(catchError(err => {
        const msg = err.status === 404
          ? `No diagnostics yet for ${icao24.toUpperCase()} — wait for the next poll cycle.`
          : `HTTP ${err.status}: ${err.message}`;
        this.aircraftError.set(msg);
        return of(null);
      }))
      .subscribe(data => {
        this.aircraftDiag.set(data);
        this.aircraftLoading.set(false);
      });
  }

  /**
   * Fetches points provenance + divergence for the given aircraft.
   * The backend returns FollowLive + FullTrack traces that were captured
   * during the ACTUAL pipeline calls — not recomputed for debug.
   */
  loadPointsDiag(icao24: string): void {
    if (!icao24) { this.pointsDiag.set(null); return; }

    this.pointsDiagLoading.set(true);
    this.pointsDiagError.set(null);

    this.http
      .get<PointsDiagnosticsDto>(
        `${this.base}/api/debug/aircraft/${encodeURIComponent(icao24.toLowerCase())}/points-diagnostics`
      )
      .pipe(catchError(err => {
        const msg = err.status === 404
          ? `No provenance traces yet for ${icao24.toUpperCase()} — wait one poll cycle with ?useCase= being sent.`
          : `HTTP ${err.status}: ${err.message}`;
        this.pointsDiagError.set(msg);
        return of(null);
      }))
      .subscribe(data => {
        this.pointsDiag.set(data);
        this.pointsDiagLoading.set(false);
      });
  }

  loadGlobalStats(windowSec = 600): void {
    this.globalLoading.set(true);

    this.http
      .get<GlobalTrackStatsDto>(`${this.base}/api/debug/tracks/stats?windowSec=${windowSec}`)
      .pipe(catchError(() => of(null)))
      .subscribe(data => {
        this.globalStats.set(data);
        this.globalLoading.set(false);
      });
  }

  clear(): void {
    this.aircraftDiag.set(null);
    this.aircraftError.set(null);
    this.globalStats.set(null);
    this.pointsDiag.set(null);
    this.pointsDiagError.set(null);
  }
}



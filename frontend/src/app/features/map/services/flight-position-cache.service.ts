import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { DebugPanelService } from '../../../core/services/debug-panel.service';
import { InterpolatedAircraft } from './aircraft-interpolation.service';
import { environment } from '../../../../environments/environment';

// ── Cache models ──────────────────────────────────────────────────────────────

/** One position record for one aircraft inside one radar lap. */
export interface CachedAircraftPosition {
  icao24:       string;
  callsign:     string | null;
  lat:          number;
  lon:          number;
  heading:      number;
  altitudeM:    number | null;
  speedMs:      number | null;
  onGround:     boolean;
}

/** One radar-lap frame (every 4 seconds, viewport-filtered). */
export interface RadarLapFrame {
  /** ISO-8601 UTC timestamp when this lap was captured. */
  capturedAtUtc: string;
  /** Wall-clock ms — used internally for window pruning. */
  capturedAtMs:  number;
  /** Aircraft visible inside the viewport at capture time. */
  aircraft:      CachedAircraftPosition[];
}

/** The full in-memory cache structure, exported as JSON. */
export interface FlightPositionCache {
  /** ICAO code of the active airport. */
  airport:      string;
  /** UTC ISO timestamp of the first frame in the cache. */
  firstFrameUtc: string;
  /** UTC ISO timestamp of the last frame in the cache. */
  lastFrameUtc:  string;
  /** Total number of frames stored. */
  frameCount:    number;
  frames:        RadarLapFrame[];
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * FlightPositionCacheService
 *
 * Records a snapshot of visible aircraft every 4 seconds (one "radar lap").
 * Only aircraft within the current Leaflet map viewport are stored.
 *
 * Storage:
 *  - In-memory ring-buffer (default 24 h retention).
 *  - Also written to localStorage under key `n2q:flight-cache`.
 *  - Provides downloadCache() to trigger a JSON file download.
 *
 * Usage:
 *  Call recordLap(states, bounds, airportIcao) from the map component on a
 *  4-second interval.  The component owns the interval lifecycle.
 */
@Injectable({ providedIn: 'root' })
export class FlightPositionCacheService {

  private readonly debug = inject(DebugPanelService);
  private readonly http  = inject(HttpClient);

  /** How long to keep frames in the ring-buffer. */
  private static readonly RETENTION_MS = 24 * 60 * 60 * 1000;   // 24 h

  /** localStorage key. */
  private static readonly LS_KEY = 'n2q:flight-cache';

  private frames: RadarLapFrame[] = [];
  private airportIcao = 'UNKNOWN';

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Record one radar lap.
   * Called every 4 seconds from the map component.
   *
   * @param states      Current interpolated aircraft states.
   * @param bounds      Current Leaflet map viewport bounds.
   * @param airportIcao Active airport ICAO code (for metadata).
   */
  recordLap(
    states:      InterpolatedAircraft[],
    bounds:      { north: number; south: number; west: number; east: number },
    airportIcao: string
  ): void {
    this.airportIcao = airportIcao;
    const nowMs  = Date.now();
    const nowUtc = new Date(nowMs).toISOString();

    // Filter to viewport only
    const inView = states.filter(
      a => !a.onGround
        && a.lat >= bounds.south && a.lat <= bounds.north
        && a.lon >= bounds.west  && a.lon <= bounds.east
    );

    const frame: RadarLapFrame = {
      capturedAtUtc: nowUtc,
      capturedAtMs:  nowMs,
      aircraft: inView.map(a => ({
        icao24:    a.icao24,
        callsign:  a.callsign,
        lat:       +a.lat.toFixed(6),
        lon:       +a.lon.toFixed(6),
        heading:   +a.heading.toFixed(1),
        altitudeM: a.baroAltitude !== null ? +a.baroAltitude.toFixed(0) : null,
        speedMs:   a.velocity    !== null ? +a.velocity.toFixed(1)    : null,
        onGround:  a.onGround,
      })),
    };

    this.frames.push(frame);

    // Prune frames older than retention window
    const cutoff = nowMs - FlightPositionCacheService.RETENTION_MS;
    let start = 0;
    while (start < this.frames.length && this.frames[start].capturedAtMs < cutoff) start++;
    if (start > 0) this.frames.splice(0, start);

    // Persist to localStorage (best-effort)
    this.persist();

    // Persist to backend as a real JSON file (best-effort, fire-and-forget)
    this.persistToServer();

    this.debug.info(
      `[Cache] lap recorded: ${frame.aircraft.length} aircraft in viewport, ` +
      `total frames=${this.frames.length}`
    );
  }

  /**
   * Returns the full cache as a structured object, ready for JSON serialisation.
   */
  getCache(): FlightPositionCache {
    return {
      airport:       this.airportIcao,
      firstFrameUtc: this.frames[0]?.capturedAtUtc ?? '',
      lastFrameUtc:  this.frames[this.frames.length - 1]?.capturedAtUtc ?? '',
      frameCount:    this.frames.length,
      frames:        this.frames,
    };
  }

  /**
   * Triggers a browser download of the current cache as a JSON file.
   * Filename: `flight-cache-{airport}-{date}.json`
   */
  downloadCache(): void {
    const cache = this.getCache();
    const json  = JSON.stringify(cache, null, 2);
    const blob  = new Blob([json], { type: 'application/json' });
    const url   = URL.createObjectURL(blob);
    const a     = document.createElement('a');
    const date  = new Date().toISOString().slice(0, 10);
    a.href     = url;
    a.download = `flight-cache-${this.airportIcao}-${date}.json`;
    a.click();
    URL.revokeObjectURL(url);
    this.debug.info(`[Cache] downloaded ${this.frames.length} frames as JSON`);
  }

  /** Number of frames currently in memory. */
  get frameCount(): number { return this.frames.length; }

  /** Clear all frames (e.g. on airport switch). */
  clear(): void {
    this.frames = [];
    try { localStorage.removeItem(FlightPositionCacheService.LS_KEY); } catch { /* ignore */ }
    this.debug.info('[Cache] cleared');
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  /** POST the full cache to the backend so it is saved as a JSON file on disk. */
  private persistToServer(): void {
    const cache = this.getCache();
    this.http
      .post(`${environment.apiBaseUrl}/api/cache/flight-positions`, cache, {
        headers: { 'Content-Type': 'application/json' },
      })
      .subscribe({
        // silent fire-and-forget — errors are non-critical
        error: err => this.debug.warn(`[Cache] server persist failed: ${err?.message ?? err}`),
      });
  }

  private persist(): void {
    try {
      // Only persist the last 15 minutes to keep localStorage small
      const recentCutoff = Date.now() - 15 * 60 * 1000;
      const recent = this.frames.filter(f => f.capturedAtMs >= recentCutoff);
      const payload: FlightPositionCache = {
        airport:       this.airportIcao,
        firstFrameUtc: recent[0]?.capturedAtUtc ?? '',
        lastFrameUtc:  recent[recent.length - 1]?.capturedAtUtc ?? '',
        frameCount:    recent.length,
        frames:        recent,
      };
      localStorage.setItem(
        FlightPositionCacheService.LS_KEY,
        JSON.stringify(payload)
      );
    } catch {
      // localStorage may be full or unavailable — silently ignore
    }
  }
}


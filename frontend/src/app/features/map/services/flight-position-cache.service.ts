import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { forkJoin, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';
import { DebugPanelService } from '../../../core/services/debug-panel.service';
import { InterpolatedAircraft } from './aircraft-interpolation.service';
import { ApiService } from '../../../core/services/api.service';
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
  /** Data tier used for this position ('smoothInterpolated' | 'interpolated' | 'animated'). */
  trackTier:    'smoothInterpolated' | 'interpolated' | 'animated';
  /** Overall track quality reported by the backend, null when using animated fallback. */
  trackQuality: 'Poor' | 'Improving' | 'Good' | null;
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
 * Only airborne aircraft within the current Leaflet map viewport are stored.
 *
 * POSITION QUALITY PRIORITY
 * ═════════════════════════
 * For each visible aircraft the service requests the backend Tier 3 smooth
 * interpolated track (30-minute window, 4-second steps) and uses the MOST
 * RECENT backend point as the cached position.  This gives the highest
 * physical accuracy (Gaussian + Chaikin smoothed) rather than the animated
 * dead-reckoned or lower-tier position that the animation loop provides.
 *
 *   1. Tier 3 — SmoothedInterpolated  (GET …/interpolated/smooth)
 *   2. Tier 2 — Interpolated          (GET …/interpolated)          fallback
 *   3. Animated state                  from getInterpolatedStates()  last resort
 *
 * The `trackTier` and `trackQuality` fields on each CachedAircraftPosition
 * record which source was used, making quality auditing straightforward.
 *
 * Storage:
 *  - In-memory ring-buffer (default 24 h retention).
 *  - Also written to localStorage under key `n2q:flight-cache`.
 *  - Provides downloadCache() to trigger a JSON file download.
 *
 * Usage:
 *  Call recordLapFromBackendTracks(states, bounds, airportIcao) from the map
 *  component on a 4-second interval.  The component owns the interval lifecycle.
 */
@Injectable({ providedIn: 'root' })
export class FlightPositionCacheService {

  private readonly debug = inject(DebugPanelService);
  private readonly http  = inject(HttpClient);
  private readonly api   = inject(ApiService);

  /** How long to keep frames in the ring-buffer. */
  private static readonly RETENTION_MS = 24 * 60 * 60 * 1000;   // 24 h

  /** localStorage key. */
  private static readonly LS_KEY = 'n2q:flight-cache';

  /**
   * Track window sent to the backend: 30 minutes back → now.
   * Wide enough to guarantee points even for recently-appeared aircraft.
   * (The animation track window is 10 min; the cache uses 30 min to ensure
   * we always get the most-recent backend point for the recorded position.)
   */
  private static readonly TRACK_WINDOW_MS = 30 * 60 * 1000;   // 30 min

  private frames: RadarLapFrame[] = [];
  private airportIcao = 'UNKNOWN';

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Record one radar lap using the HIGHEST-QUALITY backend track data.
   *
   * For every airborne aircraft visible in the viewport:
   *   1. Fetch Tier 3 smooth interpolated track (stepSeconds=4, last 30 min).
   *   2. Fall back to Tier 2 interpolated on HTTP error.
   *   3. Fall back to the animated state if both backend tiers fail.
   *
   * The most-recent point from the backend track is used as the cached
   * position, ensuring what is stored matches the actual flight path to the
   * highest available precision — not dead-reckoned or visually-animated data.
   *
   * @param states      Current interpolated aircraft states (for viewport filter + fallback).
   * @param bounds      Current Leaflet map viewport bounds.
   * @param airportIcao Active airport ICAO code (for metadata).
   */
  recordLapFromBackendTracks(
    states:      InterpolatedAircraft[],
    bounds:      { north: number; south: number; west: number; east: number },
    airportIcao: string
  ): void {
    this.airportIcao = airportIcao;
    const nowMs  = Date.now();
    const nowUtc = new Date(nowMs);
    const from   = new Date(nowMs - FlightPositionCacheService.TRACK_WINDOW_MS);

    // Filter to viewport only — exclude ground traffic
    const inView = states.filter(
      a => !a.onGround
        && a.lat >= bounds.south && a.lat <= bounds.north
        && a.lon >= bounds.west  && a.lon <= bounds.east
    );

    if (inView.length === 0) {
      // Nothing in view — record an empty frame immediately
      this._commitFrame([], nowMs, nowUtc.toISOString());
      return;
    }

    // Build one observable per aircraft: Tier 3 → Tier 2 → animated fallback
    const trackRequests = inView.map(ac =>
      this.api
        .getSmoothedInterpolatedTrack(ac.icao24, from, nowUtc, 4)
        .pipe(
          catchError(() =>
            // Tier 2 fallback — only on HTTP error from Tier 3
            this.api.getInterpolatedTrack(ac.icao24, from, nowUtc, 4).pipe(
              catchError(() => of(null))
            )
          ),
          map(response => {
            if (response?.points?.length) {
              // Use the most recent backend point (last in ascending-time array)
              const last    = response.points[response.points.length - 1];
              const tier: 'smoothInterpolated' | 'interpolated' =
                response.tier === 'SmoothedInterpolated'
                  ? 'smoothInterpolated'
                  : 'interpolated';

              return {
                icao24:       ac.icao24,
                callsign:     ac.callsign,
                lat:          +last.lat.toFixed(6),
                lon:          +last.lon.toFixed(6),
                // Use backend heading when available; fall back to animated heading
                heading:      +(last.headingDeg ?? ac.heading).toFixed(1),
                altitudeM:    last.altM !== null ? +last.altM.toFixed(0) : ac.baroAltitude !== null ? +ac.baroAltitude.toFixed(0) : null,
                speedMs:      ac.velocity !== null ? +ac.velocity.toFixed(1) : null,
                onGround:     false,
                trackTier:    tier,
                trackQuality: (response.quality as 'Poor' | 'Improving' | 'Good') ?? null,
              } satisfies CachedAircraftPosition;
            }

            // Animated fallback — both backend tiers failed
            return {
              icao24:       ac.icao24,
              callsign:     ac.callsign,
              lat:          +ac.lat.toFixed(6),
              lon:          +ac.lon.toFixed(6),
              heading:      +ac.heading.toFixed(1),
              altitudeM:    ac.baroAltitude !== null ? +ac.baroAltitude.toFixed(0) : null,
              speedMs:      ac.velocity     !== null ? +ac.velocity.toFixed(1)     : null,
              onGround:     false,
              trackTier:    'animated' as const,
              trackQuality: null,
            } satisfies CachedAircraftPosition;
          })
        )
    );

    // Wait for ALL track requests, then commit the frame atomically
    forkJoin(trackRequests).subscribe(positions => {
      this._commitFrame(positions, nowMs, nowUtc.toISOString());
    });
  }

  /**
   * Record one radar lap directly from the animated interpolated states.
   * Use this only as an explicit fallback when backend fetches must be skipped.
   * Prefer recordLapFromBackendTracks() for the highest position quality.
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

    const inView = states.filter(
      a => !a.onGround
        && a.lat >= bounds.south && a.lat <= bounds.north
        && a.lon >= bounds.west  && a.lon <= bounds.east
    );

    const positions: CachedAircraftPosition[] = inView.map(a => ({
      icao24:       a.icao24,
      callsign:     a.callsign,
      lat:          +a.lat.toFixed(6),
      lon:          +a.lon.toFixed(6),
      heading:      +a.heading.toFixed(1),
      altitudeM:    a.baroAltitude !== null ? +a.baroAltitude.toFixed(0) : null,
      speedMs:      a.velocity     !== null ? +a.velocity.toFixed(1)     : null,
      onGround:     a.onGround,
      trackTier:    'animated' as const,
      trackQuality: null,
    }));

    this._commitFrame(positions, nowMs, nowUtc);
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

  /**
   * Commit a completed set of aircraft positions as a new radar-lap frame.
   * Handles ring-buffer pruning and persistence.
   */
  private _commitFrame(
    aircraft:  CachedAircraftPosition[],
    capturedAtMs:  number,
    capturedAtUtc: string
  ): void {
    const frame: RadarLapFrame = { capturedAtUtc, capturedAtMs, aircraft };
    this.frames.push(frame);

    // Prune frames older than retention window
    const cutoff = capturedAtMs - FlightPositionCacheService.RETENTION_MS;
    let start = 0;
    while (start < this.frames.length && this.frames[start].capturedAtMs < cutoff) start++;
    if (start > 0) this.frames.splice(0, start);

    // Tally quality breakdown for the debug log
    const t3 = aircraft.filter(a => a.trackTier === 'smoothInterpolated').length;
    const t2 = aircraft.filter(a => a.trackTier === 'interpolated').length;
    const an = aircraft.filter(a => a.trackTier === 'animated').length;

    this.debug.info(
      `[Cache] lap committed: ${aircraft.length} aircraft ` +
      `(T3=${t3} T2=${t2} animated=${an}), frames=${this.frames.length}`
    );

    // Persist to localStorage (best-effort)
    this.persist();

    // Persist to backend as a real JSON file (best-effort, fire-and-forget)
    this.persistToServer();
  }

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


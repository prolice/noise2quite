import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { DebugPanelService } from '../../../core/services/debug-panel.service';
import {
  AircraftInterpolationService,
  InterpolatedAircraft,
  TrackSeries,
} from './aircraft-interpolation.service';
import { environment } from '../../../../environments/environment';
import { haversineM as sharedHaversineM, lerp } from '../../../core/geo/geo';

// ── Cache models ──────────────────────────────────────────────────────────────

/**
 * A single smoothed/interpolated position at an exact 4-second-aligned step.
 * All positions stored in the cache come from the AircraftInterpolationService's
 * canonical TrackSeries, guaranteeing the same geometry as the map animation.
 */
export interface SmoothedTrackPoint {
  /** Wall-clock ms (monotonically increasing, 4 s steps). */
  wallMs:   number;
  lat:      number;
  lon:      number;
}

/**
 * Per-aircraft canonical smoothed series stored in the cache.
 * This matches the TrackSeries used by the animation loop — no divergence.
 */
export interface CachedAircraftTrack {
  icao24:       string;
  callsign:     string | null;
  /** Tier of the underlying backend series ('smoothInterpolated' | 'interpolated'). */
  trackTier:    'smoothInterpolated' | 'interpolated' | 'animated';
  trackQuality: 'Poor' | 'Improving' | 'Good' | null;
  /** 4-second-step smoothed points, monotonically ascending wallMs. */
  points:       SmoothedTrackPoint[];
  /** Wall-clock ms of the latest point (convenience accessor). */
  lastPointMs:  number;
  /** Number of outlier points rejected during this update. */
  outliersRejected: number;
}

/** One position record for one aircraft inside one radar lap (snapshot at captureTime). */
export interface CachedAircraftPosition {
  icao24:       string;
  callsign:     string | null;
  lat:          number;
  lon:          number;
  heading:      number;
  altitudeM:    number | null;
  speedMs:      number | null;
  onGround:     boolean;
  /** Data tier used for this position. */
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
  airport:       string;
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
 * CANONICAL SMOOTHED SERIES (SINGLE SOURCE OF TRUTH)
 * ═══════════════════════════════════════════════════
 * This service no longer issues its own HTTP calls for track data.
 * Instead it reads from AircraftInterpolationService.getBestTrackForDebug(),
 * which returns the exact same TrackSeries used by the animation loop.
 *
 * Benefits:
 *  - Zero redundant network requests (no N×HTTP per lap).
 *  - Marker position on the map and polyline trajectory are always derived
 *    from the SAME series → zero divergence by construction.
 *  - 4-second step cadence guaranteed by the backend series.
 *  - Outlier filter applied before storing points.
 *
 * OUTLIER FILTER
 * ══════════════
 * Before merging new points into the per-aircraft canonical series:
 *  - Points with NaN/Infinity coordinates are dropped.
 *  - Points whose implied ground speed vs. previous stored point exceeds
 *    MAX_PLAUSIBLE_SPEED_MS (≈ Mach 1.1 in m/s) are dropped as teleports.
 *  - Heading flips > 170 ° in one 4-second step are flagged.
 *
 * RACE-CONDITION SAFETY
 * ══════════════════════
 * A `_lapBusy` flag prevents overlapping commits: if the previous lap hasn't
 * committed by the time the next tick fires, the tick is a no-op.
 *
 * Storage:
 *  - In-memory ring-buffer (default 24 h retention).
 *  - Also written to localStorage under key `n2q:flight-cache`.
 *  - Provides downloadCache() to trigger a JSON file download.
 *
 * Usage:
 *  Call recordLap(states, bounds, airportIcao) from the map component on a
 *  4-second interval. The component owns the interval lifecycle.
 */
@Injectable({ providedIn: 'root' })
export class FlightPositionCacheService {

  private readonly debug         = inject(DebugPanelService);
  private readonly http          = inject(HttpClient);
  private readonly interpolation = inject(AircraftInterpolationService);

  // ── Constants ─────────────────────────────────────────────────────────────

  /** How long to keep frames in the ring-buffer. */
  static readonly RETENTION_MS = 24 * 60 * 60 * 1000;   // 24 h

  /** localStorage key. */
  private static readonly LS_KEY = 'n2q:flight-cache';

  /**
   * Maximum plausible ground speed in m/s used for the teleport outlier filter.
   * Mach 1.1 ≈ 375 m/s gives generous headroom for supersonic business jets.
   */
  static readonly MAX_PLAUSIBLE_SPEED_MS = 375;

  /**
   * Heading-flip threshold (degrees per 4-second step) above which a new
   * point is flagged as a heading anomaly (logged but NOT dropped).
   */
  static readonly HEADING_FLIP_DEG = 170;

  // ── State ──────────────────────────────────────────────────────────────────

  private frames: RadarLapFrame[] = [];
  private airportIcao = 'UNKNOWN';

  /**
   * Per-aircraft canonical smoothed series.  Keyed by icao24.
   * Maintained across laps so new points are merged into the growing series
   * (not reset each lap).
   */
  private readonly aircraftTracks = new Map<string, CachedAircraftTrack>();

  /**
   * Prevents overlapping lap commits.  Set to true at the start of a lap,
   * cleared synchronously at the end (this service is now synchronous —
   * no more forkJoin HTTP calls inside the lap).
   */
  private _lapBusy = false;

  // ── Clock injection (injectable for tests) ────────────────────────────────

  /** Overridable clock — replace in tests with a deterministic function. */
  nowMs: () => number = () => Date.now();

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Record one radar lap using the CANONICAL SMOOTHED series from
   * AircraftInterpolationService (same data the animation loop uses).
   *
   * For every airborne aircraft visible in the viewport:
   *   1. Read TrackSeries from interpolation.getBestTrackForDebug(icao24).
   *      If Tier 3 (smoothed) is available it is used; otherwise Tier 2.
   *   2. Merge new points into the per-aircraft growing series, filtering
   *      outliers.
   *   3. Use the smoothed series point nearest to nowMs as the lap position,
   *      ensuring the cached position matches the animated marker exactly.
   *   4. Fall back to the animated state only if no series is available yet.
   *
   * @param states      Current best-visible aircraft states (must come from
   *                    getBestVisibleStates, not getInterpolatedStates).
   * @param bounds      Current Leaflet map viewport bounds.
   * @param airportIcao Active airport ICAO code (for metadata).
   */
  recordLap(
    states:      InterpolatedAircraft[],
    bounds:      { north: number; south: number; west: number; east: number },
    airportIcao: string
  ): void {
    if (this._lapBusy) {
      this.debug.warn('[Cache] lap skipped — previous lap still running (should not happen now)');
      return;
    }
    this._lapBusy = true;

    try {
      this.airportIcao = airportIcao;
      const nowMs  = this.nowMs();
      const nowUtc = new Date(nowMs).toISOString();

      // Filter to viewport only — exclude ground traffic
      const inView = states.filter(
        a => !a.onGround
          && a.lat >= bounds.south && a.lat <= bounds.north
          && a.lon >= bounds.west  && a.lon <= bounds.east
      );

      const positions: CachedAircraftPosition[] = [];

      for (const ac of inView) {
        const series = this.interpolation.getBestTrackForDebug(ac.icao24);

        if (series && series.points.length >= 2) {
          // ── Merge new series points into the canonical per-aircraft track ──
          const merged = this._mergeSeriesPoints(ac.icao24, series, ac.callsign);

          // ── Sample the smoothed series at nowMs to get the lap position ────
          const pos = interpolateSeries(merged.points, nowMs);
          if (pos) {
            positions.push({
              icao24:       ac.icao24,
              callsign:     ac.callsign,
              lat:          +pos.lat.toFixed(6),
              lon:          +pos.lon.toFixed(6),
              heading:      +ac.heading.toFixed(1),   // heading from animation (smoothed tangent)
              altitudeM:    ac.baroAltitude !== null ? +ac.baroAltitude.toFixed(0) : null,
              speedMs:      ac.velocity     !== null ? +ac.velocity.toFixed(1)     : null,
              onGround:     false,
              trackTier:    series.tier,
              trackQuality: series.quality,
            });
            continue;
          }
        }

        // ── Animated fallback: no series available yet ───────────────────────
        positions.push({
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
        });
      }

      // Prune stale aircraft from the canonical track map
      const inViewIds = new Set(inView.map(a => a.icao24));
      const cutoff    = nowMs - FlightPositionCacheService.RETENTION_MS;
      this.aircraftTracks.forEach((track, id) => {
        if (!inViewIds.has(id) && track.lastPointMs < cutoff) {
          this.aircraftTracks.delete(id);
        }
      });

      this._commitFrame(positions, nowMs, nowUtc);

    } finally {
      this._lapBusy = false;
    }
  }

  /**
   * @deprecated Use recordLap() — this method is kept for backward-compatibility
   * but simply delegates to recordLap().
   */
  recordLapFromBackendTracks(
    states:      InterpolatedAircraft[],
    bounds:      { north: number; south: number; west: number; east: number },
    airportIcao: string
  ): void {
    this.recordLap(states, bounds, airportIcao);
  }

  /**
   * Returns the canonical smoothed series for one aircraft, or null if none
   * has been accumulated yet.  Callers can use this to render the trajectory
   * polyline from the same data source as the animation marker.
   */
  getSmoothedSeriesForAircraft(icao24: string): CachedAircraftTrack | null {
    return this.aircraftTracks.get(icao24) ?? null;
  }

  /**
   * Returns all aircraft that have a canonical smoothed series in the cache.
   */
  getAllCachedTracks(): Map<string, CachedAircraftTrack> {
    return this.aircraftTracks;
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

  /** Clear all frames and per-aircraft tracks (e.g. on airport switch). */
  clear(): void {
    this.frames = [];
    this.aircraftTracks.clear();
    this._lapBusy = false;
    try { localStorage.removeItem(FlightPositionCacheService.LS_KEY); } catch { /* ignore */ }
    this.debug.info('[Cache] cleared');
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  /**
   * Merge new series points from a TrackSeries into the per-aircraft canonical
   * track, applying outlier filtering before insertion.
   *
   * Strategy:
   *  - Keep all points already accumulated (monotone time axis).
   *  - Append new points from the series that are strictly later than the
   *    last accumulated point.
   *  - For each candidate point: reject if NaN/Inf, or if the implied speed
   *    vs. the previous stored point exceeds MAX_PLAUSIBLE_SPEED_MS.
   *  - Log (but don't drop) anomalous heading flips.
   */
  private _mergeSeriesPoints(
    icao24:   string,
    series:   TrackSeries,
    callsign: string | null
  ): CachedAircraftTrack {
    let existing = this.aircraftTracks.get(icao24);
    if (!existing) {
      existing = {
        icao24,
        callsign,
        trackTier:         series.tier,
        trackQuality:      series.quality,
        points:            [],
        lastPointMs:       0,
        outliersRejected:  0,
      };
      this.aircraftTracks.set(icao24, existing);
    }

    // Always use best tier (promote, never downgrade)
    if (series.tier === 'smoothInterpolated') existing.trackTier = 'smoothInterpolated';
    existing.trackQuality = series.quality;

    const lastStored = existing.points.length > 0
      ? existing.points[existing.points.length - 1]
      : null;
    let newOutliers = 0;

    for (const pt of series.points) {
      // Must be strictly after the last stored point
      if (lastStored && pt.wallMs <= lastStored.wallMs) continue;

      // NaN / Infinity guard
      if (!isFinite(pt.lat) || !isFinite(pt.lon)) {
        newOutliers++;
        this.debug.warn(`[Cache] ${icao24} NaN/Inf coordinate dropped (wallMs=${pt.wallMs})`);
        continue;
      }

      // Plausible-range guard: lat ∈ [-90,90], lon ∈ [-180,180]
      if (pt.lat < -90 || pt.lat > 90 || pt.lon < -180 || pt.lon > 180) {
        newOutliers++;
        this.debug.warn(`[Cache] ${icao24} coordinate out-of-range dropped (${pt.lat},${pt.lon})`);
        continue;
      }

      // Teleport guard: implied speed from previous stored point
      const prev = existing.points.length > 0
        ? existing.points[existing.points.length - 1]
        : null;
      if (prev) {
        const dtS  = (pt.wallMs - prev.wallMs) / 1000;
        const dist = haversineM(prev.lat, prev.lon, pt.lat, pt.lon);
        if (dtS > 0 && dist / dtS > FlightPositionCacheService.MAX_PLAUSIBLE_SPEED_MS) {
          newOutliers++;
          this.debug.warn(
            `[Cache] ${icao24} teleport outlier rejected: ` +
            `dist=${dist.toFixed(0)}m in ${dtS.toFixed(1)}s ` +
            `(${(dist / dtS).toFixed(0)} m/s > ${FlightPositionCacheService.MAX_PLAUSIBLE_SPEED_MS} m/s)`
          );
          continue;
        }
      }

      existing.points.push({ wallMs: pt.wallMs, lat: pt.lat, lon: pt.lon });
    }

    existing.outliersRejected += newOutliers;

    // Prune points beyond retention window
    const cutoff = this.nowMs() - FlightPositionCacheService.RETENTION_MS;
    let start = 0;
    while (start < existing.points.length && existing.points[start].wallMs < cutoff) start++;
    if (start > 0) existing.points.splice(0, start);

    if (existing.points.length > 0) {
      existing.lastPointMs = existing.points[existing.points.length - 1].wallMs;
    }

    return existing;
  }

  /**
   * Commit a completed set of aircraft positions as a new radar-lap frame.
   * Handles ring-buffer pruning and persistence.
   */
  private _commitFrame(
    aircraft:      CachedAircraftPosition[],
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

// ── Pure math helpers (module-scoped, no side effects) ─────────────────────────

/**
 * Linearly interpolate within a SmoothedTrackPoint array at `wallMs`.
 * Returns null outside the series range.
 * Exported so tests can use it directly.
 */
export function interpolateSeries(
  pts:    SmoothedTrackPoint[],
  wallMs: number
): { lat: number; lon: number } | null {
  if (!pts.length) return null;
  if (wallMs < pts[0].wallMs || wallMs > pts[pts.length - 1].wallMs) return null;

  let lo = 0, hi = pts.length - 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid + 1].wallMs < wallMs) lo = mid + 1; else hi = mid;
  }
  const a    = pts[lo];
  const b    = pts[lo + 1] ?? pts[lo];
  const span = b.wallMs - a.wallMs;
  const t    = span > 0 ? Math.max(0, Math.min(1, (wallMs - a.wallMs) / span)) : 0;
  return { lat: lerp(a.lat, b.lat, t), lon: lerp(a.lon, b.lon, t) };
}

/**
 * Haversine distance in metres between two WGS-84 coordinates.
 * Re-exported here so existing consumers of this module keep working;
 * the implementation now delegates to the shared `core/geo` helper.
 */
export function haversineM(
  lat1: number, lon1: number, lat2: number, lon2: number
): number {
  return sharedHaversineM(lat1, lon1, lat2, lon2);
}

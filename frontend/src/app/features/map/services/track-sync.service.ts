import { Injectable, inject, OnDestroy } from '@angular/core';
import { BehaviorSubject, Subscription, of } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { ApiService } from '../../../core/services/api.service';
import { AircraftInterpolationService, TrackSeries } from './aircraft-interpolation.service';
import { DebugPanelService } from '../../../core/services/debug-panel.service';
import { haversineM } from '../../../core/geo/geo';

// ── Constants ──────────────────────────────────────────────────────────────────

/** Haversine distance above which we consider the pipelines diverged (metres). */
const DIVERGENCE_THRESHOLD_M = 25;

/** Minimum ms between forced reloads for the same aircraft (anti-spam). */
const MIN_RELOAD_INTERVAL_MS = 10_000;

/** How far back to fetch when reloading tracks (ms). */
const TRACK_WINDOW_MS = 10 * 60 * 1_000;

/** ms between conformity checks. */
const CHECK_INTERVAL_MS = 1_500;

// ── Per-aircraft reload state ─────────────────────────────────────────────────

export interface AircraftSyncState {
  icao24:            string;
  /** Most recent divergence distance in metres (NaN if not yet checked). */
  lastDivergenceM:   number;
  /** Monotonic ms when the last divergence was detected. */
  lastMismatchMs:    number;
  /** Number of divergence events total. */
  divergenceEvents:  number;
  /** Number of forced reloads triggered. */
  reloadCount:       number;
  /** Monotonic ms when the last reload was initiated. */
  lastReloadMs:      number;
  /** Why the last reload was triggered. */
  lastReloadReason:  'revisionChanged' | 'divergenceDetected' | null;
  /** Backend revision at which the cached track was fetched. */
  cachedRevision:    number;
}

// ── Global counters ───────────────────────────────────────────────────────────

export interface SyncStats {
  /** Backend revision currently held by this frontend session. */
  backendRevision:       number;
  /** UTC string of the last revision update reported by the backend. */
  backendUpdatedAtUtc:   string;
  /** Total divergence events across all aircraft. */
  divergenceEventsTotal: number;
  /** Total forced reloads across all aircraft. */
  autoReloadsTotal:      number;
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * TrackSyncService — keeps smoothed tracks coherent with the backend revision.
 *
 * Responsibilities:
 *  1. Polls GET /api/traffic/revision after each traffic snapshot to detect
 *     when the backend has rebuilt smoothed tracks (revision increment).
 *  2. When revision changes: force-reload the smoothed track for the selected
 *     aircraft immediately; other aircraft are reloaded on next poll.
 *  3. Runs a 1.5-second conformity check for the selected aircraft:
 *     compare live animation position vs smoothed-series position at nowMs.
 *     If distance > 25 m → mark divergence → force-reload → rebind.
 *  4. Exposes all counters via `stats$` for the debug UI.
 *  5. Anti-spam: max 1 reload per aircraft per 10 seconds.
 */
@Injectable({ providedIn: 'root' })
export class TrackSyncService implements OnDestroy {

  private readonly api           = inject(ApiService);
  private readonly interpolation = inject(AircraftInterpolationService);
  private readonly debug         = inject(DebugPanelService);

  // ── Public observables ────────────────────────────────────────────────────
  readonly stats$ = new BehaviorSubject<SyncStats>({
    backendRevision:       0,
    backendUpdatedAtUtc:   '',
    divergenceEventsTotal: 0,
    autoReloadsTotal:      0,
  });

  // ── Private state ─────────────────────────────────────────────────────────
  private _knownRevision  = -1;       // -1 = never seen
  private _aircraftStates = new Map<string, AircraftSyncState>();
  private _conformityTimer: ReturnType<typeof setInterval> | null = null;
  private _reloadSubs     = new Map<string, Subscription>();

  private _divTotal   = 0;
  private _reloadTotal = 0;
  private _selectedIcao: string | null = null;

  // ─── Lifecycle ─────────────────────────────────────────────────────────────

  startConformityChecker(): void {
    if (this._conformityTimer !== null) return;
    this._conformityTimer = setInterval(() => this._runConformityCheck(), CHECK_INTERVAL_MS);
  }

  stopConformityChecker(): void {
    if (this._conformityTimer !== null) {
      clearInterval(this._conformityTimer);
      this._conformityTimer = null;
    }
  }

  /** Call when the user selects / deselects an aircraft. */
  setSelectedAircraft(icao24: string | null): void {
    this._selectedIcao = icao24;
  }

  ngOnDestroy(): void {
    this.stopConformityChecker();
    this._reloadSubs.forEach(s => s.unsubscribe());
  }

  // ─── Called by TrafficService on each successful snapshot ─────────────────

  /**
   * Called immediately after a new traffic snapshot is received.
   * Fetches the current backend revision; if changed, triggers targeted
   * reloads (selected aircraft first, others staggered to avoid bursts).
   *
   * @param visibleIcaos  ICAO24 codes of currently airborne/visible aircraft.
   */
  handleSnapshot(visibleIcaos: string[]): void {
    this.api.getTrafficRevision()
      .pipe(catchError(() => of(null)))
      .subscribe(r => {
        if (!r) return;

        const newRevision     = r.revision;
        const revisionChanged = newRevision !== this._knownRevision && this._knownRevision !== -1;

        this._updateStats({ backendRevision: newRevision, backendUpdatedAtUtc: r.updatedAtUtc });

        if (this._knownRevision === -1) {
          // First time — record but don't reload (we just fetched tracks during the poll)
          this._knownRevision = newRevision;
          this.debug.info(`[TrackSync] initial revision=${newRevision}`);
          return;
        }

        this._knownRevision = newRevision;

        if (!revisionChanged) return;

        this.debug.info(
          `[TrackSync] revision → ${newRevision} | ` +
          `reloading ${visibleIcaos.length} aircraft (selected first)`
        );

        // Mark all known aircraft caches as stale for this revision
        this._aircraftStates.forEach((state, id) => {
          if (state.cachedRevision !== newRevision) {
            // Will be refreshed when they are the selected aircraft or on next poll
          }
        });

        // Selected aircraft: reload immediately
        const selected = this._selectedIcao;
        if (selected && visibleIcaos.includes(selected)) {
          this._reloadTrack(selected, 'revisionChanged');
        }

        // Others: stagger reloads to avoid burst
        let delay = 300;
        for (const icao of visibleIcaos) {
          if (icao === selected) continue;
          setTimeout(() => this._reloadTrack(icao, 'revisionChanged'), delay);
          delay += 40;
        }
      });
  }

  // ─── Conformity check ──────────────────────────────────────────────────────

  private _runConformityCheck(): void {
    const icao = this._selectedIcao;
    if (!icao) return;

    const nowMs = performance.now() + (Date.now() - performance.now()); // monotonic-aligned

    // Live animation position
    const liveState = this.interpolation.getBestVisibleState(icao, nowMs);
    if (!liveState) return;

    // Smoothed series position (same series used by animation)
    const series = this.interpolation.getBestTrackForDebug(icao);
    if (!series || series.pointCount < 2) return;

    const seriesPos = this._interpolateSeriesAt(series, nowMs);
    if (!seriesPos) return;

    const dist = haversineM(liveState.lat, liveState.lon, seriesPos.lat, seriesPos.lon);

    // Update per-aircraft state
    const state = this._ensureState(icao);
    state.lastDivergenceM = dist;

    if (dist > DIVERGENCE_THRESHOLD_M) {
      state.lastMismatchMs   = nowMs;
      state.divergenceEvents++;
      this._divTotal++;

      this.debug.info(
        `[TrackSync] ⚠ divergence ${icao}: ${dist.toFixed(1)}m > ${DIVERGENCE_THRESHOLD_M}m — ` +
        `live=(${liveState.lat.toFixed(5)},${liveState.lon.toFixed(5)}) ` +
        `series=(${seriesPos.lat.toFixed(5)},${seriesPos.lon.toFixed(5)})`
      );

      this._updateStats({ divergenceEventsTotal: this._divTotal });

      // Auto-heal: reload if not too recent
      const sinceLastReload = nowMs - state.lastReloadMs;
      if (sinceLastReload >= MIN_RELOAD_INTERVAL_MS) {
        this._reloadTrack(icao, 'divergenceDetected');
      } else {
        this.debug.info(
          `[TrackSync] reload suppressed (${(sinceLastReload / 1000).toFixed(1)}s < ${MIN_RELOAD_INTERVAL_MS / 1000}s cooldown)`
        );
      }
    }

    this._updateStats({ divergenceEventsTotal: this._divTotal });
  }

  // ─── Track reload ──────────────────────────────────────────────────────────

  private _reloadTrack(icao: string, reason: 'revisionChanged' | 'divergenceDetected'): void {
    const nowMs = Date.now();
    const state = this._ensureState(icao);

    // Anti-spam
    if (nowMs - state.lastReloadMs < MIN_RELOAD_INTERVAL_MS) {
      return;
    }

    state.lastReloadMs    = nowMs;
    state.reloadCount++;
    state.lastReloadReason = reason;
    this._reloadTotal++;
    this._updateStats({ autoReloadsTotal: this._reloadTotal });

    this.debug.info(
      `[TrackSync] reloading ${icao} (reason=${reason}, reloadCount=${state.reloadCount})`
    );

    // Cancel any in-flight reload for this aircraft
    this._reloadSubs.get(icao)?.unsubscribe();

    const trackTo   = new Date(nowMs);
    const trackFrom = new Date(nowMs - TRACK_WINDOW_MS);

    const sub = this.api
      .getSmoothedInterpolatedTrack(icao, trackFrom, trackTo, 4, 'FollowLive')
      .pipe(
        catchError(() =>
          this.api.getInterpolatedTrack(icao, trackFrom, trackTo, 4, 'FollowLive').pipe(
            catchError(() => of(null))
          )
        )
      )
      .subscribe(response => {
        if (!response?.points?.length) {
          this.debug.info(`[TrackSync] reload ${icao} returned empty — skipping`);
          return;
        }

        const tier: 'smoothInterpolated' | 'interpolated' =
          response.tier === 'SmoothedInterpolated' ? 'smoothInterpolated' : 'interpolated';
        const quality = (response.quality as 'Poor' | 'Improving' | 'Good') ?? null;

        // Update the revision we cached this track at
        state.cachedRevision = (response as any).revision ?? this._knownRevision;

        // Push the fresh track into the interpolation service — this atomically
        // rebinds the animation pipeline to the new series on the NEXT tick.
        this.interpolation.pushBackendTrack(icao, response.points, tier, quality);

        this.debug.info(
          `[TrackSync] reloaded ${icao}: tier=${tier} pts=${response.points.length} ` +
          `rev=${state.cachedRevision}`
        );
      });

    this._reloadSubs.set(icao, sub);
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /** Returns current per-aircraft state (creates if absent). */
  getAircraftState(icao: string): AircraftSyncState | null {
    return this._aircraftStates.get(icao.toLowerCase()) ?? null;
  }

  private _ensureState(icao: string): AircraftSyncState {
    const key = icao.toLowerCase();
    let s = this._aircraftStates.get(key);
    if (!s) {
      s = {
        icao24: key,
        lastDivergenceM:  NaN,
        lastMismatchMs:   0,
        divergenceEvents: 0,
        reloadCount:      0,
        lastReloadMs:     0,
        lastReloadReason: null,
        cachedRevision:   -1,
      };
      this._aircraftStates.set(key, s);
    }
    return s;
  }

  private _updateStats(patch: Partial<SyncStats>): void {
    this.stats$.next({ ...this.stats$.value, ...patch });
  }

  private _interpolateSeriesAt(
    series: TrackSeries,
    wallMs: number,
  ): { lat: number; lon: number } | null {
    const pts = series.points;
    if (!pts.length) return null;
    if (wallMs < pts[0].wallMs || wallMs > pts[pts.length - 1].wallMs) return null;

    // Binary search for the interval
    let lo = 0, hi = pts.length - 2;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid + 1].wallMs < wallMs) lo = mid + 1; else hi = mid;
    }
    const a    = pts[lo];
    const b    = pts[lo + 1] ?? pts[lo];
    const span = b.wallMs - a.wallMs;
    const t    = span > 0 ? Math.max(0, Math.min(1, (wallMs - a.wallMs) / span)) : 0;
    return { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) };
  }
}

// Haversine distance is imported from ../../../core/geo/geo so the conformity
// check uses identical geometry to the rest of the animation pipeline.



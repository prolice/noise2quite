import { Injectable, inject, signal } from '@angular/core';
import { AircraftState } from '../../../core/models/traffic.models';
import { InterpolatedTrajectoryPoint } from '../../../core/models/trajectory.models';
import { DebugPanelService } from '../../../core/services/debug-panel.service';
import {
  TierDecisionTrace,
  TierFailureReason,
  TierDegradationSummary,
  PipelineTimeInfo,
} from '../../../core/models/tier-decision.models';
import { aggregateTierDecisionTraces } from './tier-decision-aggregator';
import { haversineM, bearingDeg, lerp, lerpAngle as lerpHeadingShared } from '../../../core/geo/geo';

// ── Trail support ──────────────────────────────────────────────────────────────

export interface TrailPoint {
  lat:          number;
  lon:          number;
  recordedAtMs: number;
}

// ── Internal snapshot model ────────────────────────────────────────────────────

export interface TimedSnapshot {
  timestampMs:  number;
  receivedAtMs: number;
  byId:         Map<string, AircraftState>;
}

// ── Checkpoint ────────────────────────────────────────────────────────────────

export interface Checkpoint {
  lat:     number;
  lon:     number;
  heading: number;
  /** Absolute wall-clock ms this checkpoint is valid at. */
  timeMs:  number;
  /** Which data tier this checkpoint came from. */
  tier:    'smoothInterpolated' | 'interpolated' | 'deadReckoned';
}

// ── Interpolated state ─────────────────────────────────────────────────────────

export interface AirSpeeds { indicatedKt: number | null; trueKt: number | null; mach: number | null }

export interface InterpolatedAircraft {
  icao24:        string;
  lat:           number;
  lon:           number;
  heading:       number;
  baroAltitude:  number | null;
  velocity:      number | null;
  verticalRate:  number | null;
  callsign:      string | null;
  originCountry: string | null;
  onGround:      boolean;
  isNew:         boolean;
  targetLat:     number;
  targetLon:     number;
  alpha:         number;
  /** Best tier used for this aircraft's checkpoint chain. */
  trackTier:     'smoothInterpolated' | 'interpolated' | 'deadReckoned';
  /** Track quality from the backend (Poor / Improving / Good), null for dead-reckoned. */
  trackQuality:  'Poor' | 'Improving' | 'Good' | null;
  /** In a past flight: as the aircraft sent them, for the standard pressure and above the WGS84 ellipsoid (ft). baroAltitude is the one above the sea. */
  pressureFt?:   number | null;
  satelliteFt?:  number | null;
  /** In a past flight: speeds in the air around the aircraft. */
  air?:          AirSpeeds | null;
  /** In a replay: near the runway, where no position was received. */
  estimated?:    boolean;
  /** In a replay: its track is made from fewer positions than the others. */
  rebuilt?:      boolean;
}

export interface FuturePosition {
  icao24:   string;
  callsign: string | null;
  lat:      number;
  lon:      number;
  heading:  number;
  aheadMs:  number;
}

// ── Per-tick instrumentation ────────────────────────────────────────────────────

export interface TickStats {
  stateCount:        number;
  /** Average age of the most-recent snapshot relative to nowMs (seconds). */
  avgSnapshotAgeS:   number;
  /** Number of aircraft using dead-reckoning tier this tick. */
  deadReckonedCount: number;
  /** Number of aircraft whose checkpoint chain has been extrapolated past its end. */
  extrapolatedCount: number;
  /** Number of aircraft using Tier 3 (smooth). */
  tier3Count:        number;
  /** Number of aircraft using Tier 2 (interpolated). */
  tier2Count:        number;
  /**
   * Number of aircraft for which getBestVisibleStates used the smoothed
   * TrackSeries directly (i.e. the highest-quality position source).
   * Must be > 0 when Tier-3 aircraft are visible.
   */
  smoothedUsedCount: number;
  /**
   * Number of aircraft for which getBestVisibleStates fell back to the
   * checkpoint-chain path (no TrackSeries available, or series expired).
   */
  fallbackUsedCount: number;
}

// ── Per-snapshot instrumentation ────────────────────────────────────────────────

export interface SnapshotStats {
  receivedAtMs:   number;
  totalFlights:   number;
  newFlights:     number;
  updatedFlights: number;
  removedFlights: number;
  tier3:          number;
  tier2:          number;
  deadReckoned:   number;
}

// ── Unified debug/animation track types ───────────────────────────────────────

/** One position of a track, on the browser's clock. What is absent follows from the track. */
export interface SeriesPoint {
  wallMs:          number;
  lat:             number;
  lon:             number;
  altM?:           number | null;
  headingDeg?:     number | null;
  speedMs?:        number | null;
  verticalRateMs?: number | null;
  onGround?:       boolean;
}

/**
 * A time-ordered series of backend track points enriched with wall-clock ms.
 * This is the SINGLE SOURCE OF TRUTH shared by both the animation loop and
 * the debug full-track overlay.
 */
export interface TrackSeries {
  icao24:       string;
  /** Wall-clock ms aligned to snapshotReceivedAtMs (same offset used by checkpoint builder). */
  points:       SeriesPoint[];
  tier:         'smoothInterpolated' | 'interpolated';
  quality:      'Poor' | 'Improving' | 'Good' | null;
  fetchedAtMs:  number;
  /** Wall-clock ms of the first and last points. */
  firstWallMs:  number;
  lastWallMs:   number;
  pointCount:   number;
}

/**
 * Explains which source drives the animation for a given aircraft at query time.
 */
export interface TrackSourceInfo {
  icao24:         string;
  /** 'smoothed' = T3, 'interpolated' = T2, 'deadReckoned' = DR-only. */
  source:         'smoothed' | 'interpolated' | 'deadReckoned';
  tier:           1 | 2 | 3;
  quality:        'Poor' | 'Improving' | 'Good' | null;
  reasons:        string[];
  /** True if the checkpoint chain covers nowMs (passed by the caller). */
  coversNow:      boolean;
  checkpointCount: number;
}

// ── Per-aircraft backend track cache entry ────────────────────────────────────

interface BackendTrackEntry {
  /** Absolute wall-clock time at which this track was fetched. */
  fetchedAtMs: number;
  /** Sorted ascending by timestampUtc. */
  points:      InterpolatedTrajectoryPoint[];
  tier:        'smoothInterpolated' | 'interpolated';
  /** Quality reported by the backend ('Poor' | 'Improving' | 'Good'). */
  quality:     'Poor' | 'Improving' | 'Good' | null;
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * AircraftInterpolationService — tier-aware checkpoint-based smooth animation.
 *
 * SINGLE SOURCE OF TRUTH
 * ══════════════════════
 * Both the animation loop and the debug full-track overlay use the SAME
 * underlying backendTracks cache. `getInterpolatedStates` (animation) and
 * `getBestTrackForDebug` (debug overlay) both read from this shared store.
 * There is no separate HTTP fetch in the debug path.
 *
 * PRIORITY ORDER FOR CHECKPOINT BUILDING
 * ═══════════════════════════════════════
 * 1. Smooth Interpolated (Tier 3) — Gaussian+Chaikin pre-smoothed 4 s backend points
 * 2. Interpolated         (Tier 2) — Raw-valid 4 s backend points
 * 3. Dead-reckoning       (Tier 0) — Computed from last known heading/speed
 *
 * HEADING
 * ═══════
 * Catmull-Rom central-difference tangent (p[i-1] → p[i+1]) at each backend
 * grid point gives smooth arcs through turns. Bidirectional EMA is applied
 * afterward for the sub-4 s interpolation window.
 *
 * VISUAL CONTINUITY
 * ═════════════════
 * On every rebuild the existing chain is evaluated at nowMs and used as
 * CP[0] (seed) so the aircraft icon never jumps regardless of which tier.
 *
 * MONOTONIC TIMING
 * ════════════════
 * Uses performance.now() + a captured epoch offset, immune to NTP/DST jumps.
 *
 * EXTRAPOLATION CAP
 * ═════════════════
 * When nowMs > last-checkpoint + EXTRAPOLATION_CAP_MS the aircraft is held
 * at its last known position (no ghost movement) and counted as "extrapolated".
 */
@Injectable({ providedIn: 'root' })
export class AircraftInterpolationService {

  private readonly debug = inject(DebugPanelService);

  /** Raw level: show each position as received until the next one, without any curve. */
  holdPositions = false;

  private readonly snapshots: TimedSnapshot[] = [];
  private static readonly MAX_SNAPSHOTS = 8;

  private readonly checkpointCache = new Map<string, Checkpoint[]>();
  private readonly trailBuffer     = new Map<string, TrailPoint[]>();

  /** icao24 → latest backend track (Tier 3 preferred, Tier 2 fallback). */
  private readonly backendTracks = new Map<string, BackendTrackEntry>();

  /**
   * Wall-clock offset used when aligning backend track points to the
   * most-recent snapshot's receivedAtMs. Stored per-aircraft so debug
   * rendering uses the exact same offset as the animation.
   * icao24 → offset ms (clientMonoNowMs - serverTrackTimeMs)
   */
  private readonly trackOffsets = new Map<string, number>();

  /**
   * Set of aircraft whose track offset was anchored to a server-clock
   * reading (via {@link pushBackendTrack}'s serverNowMs). Anchored offsets
   * are NOT overwritten by the snapshot-receive heuristic — once we have
   * a server-clock anchor it is the authoritative source of truth and
   * subsequent rebuilds should not perturb it.
   */
  private readonly serverAnchoredOffsets = new Set<string>();

  // ── Monotonic clock base ───────────────────────────────────────────────────
  private readonly perfEpochMs = Date.now() - performance.now();
  private monoNow(): number { return this.perfEpochMs + performance.now(); }

  // ── Constants ─────────────────────────────────────────────────────────────
  static readonly TRAIL_WINDOW_MS          = 90_000;
  private static readonly TRAIL_MAX        = 300;
  static readonly CHECKPOINT_INTERVAL_MS   = 4_000;
  private static readonly LOOKAHEAD_MS     = 60_000;
  private static readonly STATIONARY_M     = 50;
  private static readonly TRACK_HORIZON_MS = 10 * 60 * 1_000;
  private static readonly BEHIND_DOT_THRESHOLD = -0.34;
  private static readonly STALE_GRACE_MS   = 30_000;
  private static readonly DEBUG_TICK_EVERY = 10;

  static readonly EXTRAPOLATION_CAP_MS = 8_000;
  static readonly TRAIL_DIST_M = 40;

  /** How far behind real time the map is. The server says it with each answer. */
  readonly displayDelayMs = signal(100_000);

  /**
   * Safety margin (ms) added to the actual track-end age when picking the
   * dynamic smooth-eval delay. Keeps the sample point slightly inside the
   * series end so a tick that arrives a few ms early doesn't trip the
   * "ahead of series end" branch.
   */
  static readonly SMOOTH_EVAL_SAFETY_MARGIN_MS = 5_000;

  /**
   * Tolerance used when checking whether a track series "covers" the current
   * evaluation time.  If evalNowMs > series.lastWallMs but the overshoot is
   * within this window, the series is treated as covering evalNowMs and the
   * sample time is clamped to lastWallMs.
   * Accounts for the ~1–3 s lag between cache refresh and animation tick.
   */
  static readonly TRACK_COVERAGE_TOLERANCE_MS = 3_000;

  private _tickCount = 0;
  private _lastAlpha = 0;

  /**
   * Published after every getBestVisibleStates() call as an immutable snapshot.
   * Exposed as a Signal so the template reads a consistent value through the
   * full Angular change-detection cycle — prevents NG0100
   * (ExpressionChangedAfterItHasBeenCheckedError).
   */
  readonly tickStats = signal<TickStats>({
    stateCount: 0, avgSnapshotAgeS: 0,
    deadReckonedCount: 0, extrapolatedCount: 0,
    tier3Count: 0, tier2Count: 0,
    smoothedUsedCount: 0, fallbackUsedCount: 0,
  });

  /**
   * Per-tick aggregated tier degradation summary.
   * Updated on every getBestVisibleStates() call.
   * Consumed by the debug panel's right-hand "Why not best tier?" column.
   */
  readonly pipelineSummary = signal<TierDegradationSummary>({
    visibleCount: 0, tier3Count: 0, tier2Count: 0, tier1Count: 0,
    tier3Reasons: [], tier2Reasons: [], fallbackReasons: [],
  });

  /**
   * Per-tick timestamps used during tier evaluation.
   * Updated on every getBestVisibleStates() call.
   * Surfaces renderNowMs and smoothEvalNowMs in the debug panel so it is
   * obvious which time drove each tier decision.
   */
  readonly pipelineTimeInfo = signal<PipelineTimeInfo>({
    renderNowMs:         0,
    smoothEvalNowMs:     0,
    coverageToleranceMs: AircraftInterpolationService.TRACK_COVERAGE_TOLERANCE_MS,
  });

  /** @deprecated Use tickStats signal. Kept for backward-compat with unit tests. */
  get lastTickStats(): TickStats { return this.tickStats(); }

  lastSnapshotStats: SnapshotStats | null = null;

  /**
   * Set to true when the mismatch assertion fires (debug mode only):
   * the position computed from the smoothed TrackSeries differs by more
   * than 25 m from the position the animation actually rendered.
   * Cleared automatically when it drops back below threshold.
   */
  pipelinesMismatch = false;

  get currentAlpha(): number { return this._lastAlpha; }
  readonly isDelayedMode = true;
  setDelayedMode(_: boolean): void { /* always delayed */ }

  // ─── Public API ─────────────────────────────────────────────────────────────

  pushSnapshot(timestampMs: number, aircraft: AircraftState[]): void {
    const last = this.snapshots[this.snapshots.length - 1];
    if (last && timestampMs <= last.timestampMs) return;

    const receivedAtMs = this.monoNow();

    const snap: TimedSnapshot = {
      timestampMs,
      receivedAtMs,
      byId: new Map(
        aircraft
          .filter(a => a.latitude != null && a.longitude != null)
          .map(a => [a.icao24, a])
      ),
    };

    // ── Per-snapshot stats ────────────────────────────────────────────────
    const prevSnap = this.snapshots[this.snapshots.length - 1];
    const prevIds  = prevSnap ? new Set(prevSnap.byId.keys()) : new Set<string>();
    const currIds  = new Set(snap.byId.keys());

    let newFlights = 0, updatedFlights = 0, removedFlights = 0;
    let tier3 = 0, tier2 = 0, dr = 0;

    for (const id of currIds) {
      if (!prevIds.has(id)) newFlights++; else updatedFlights++;
    }
    for (const id of prevIds) {
      if (!currIds.has(id)) removedFlights++;
    }
    for (const id of currIds) {
      const e = this.backendTracks.get(id);
      if (!e)                               dr++;
      else if (e.tier === 'smoothInterpolated') tier3++;
      else                                  tier2++;
    }

    this.lastSnapshotStats = {
      receivedAtMs, totalFlights: currIds.size,
      newFlights, updatedFlights, removedFlights, tier3, tier2, deadReckoned: dr,
    };

    this.debug.info(
      `[Interp] snapshot: total=${currIds.size} new=${newFlights} ` +
      `updated=${updatedFlights} removed=${removedFlights} ` +
      `T3=${tier3} T2=${tier2} DR=${dr}`
    );

    this.snapshots.push(snap);
    if (this.snapshots.length > AircraftInterpolationService.MAX_SNAPSHOTS) {
      this.snapshots.splice(0, this.snapshots.length - AircraftInterpolationService.MAX_SNAPSHOTS);
    }

    // Prune backendTracks / checkpointCache / trailBuffer for aircraft absent
    // from ALL recent snapshots (prevents unbounded memory growth).
    const allKnownIds = new Set<string>();
    for (const s of this.snapshots) s.byId.forEach((_, id) => allKnownIds.add(id));
    for (const id of this.backendTracks.keys()) {
      if (!allKnownIds.has(id)) {
        this.backendTracks.delete(id);
        this.checkpointCache.delete(id);
        this.trailBuffer.delete(id);
        this.trackOffsets.delete(id);
        this.serverAnchoredOffsets.delete(id);
      }
    }

    this._rebuildCheckpoints();
  }

  /**
   * Push a new backend-track series for an aircraft.
   *
   * When the caller can provide a <strong>server-clock anchor</strong> via
   * <code>serverNowMs</code> we use it to fix wall-clock alignment: the offset
   * between client `monoNow()` and the backend's `serverNowUtc` is derived
   * from the same observation that produced the series, so it does not
   * wobble with network jitter the way the old "snapshotReceivedAt −
   * lastTrackMs" trick did (TRACKS_REVIEW.md §3.A11).
   *
   * @param serverNowMs server's clock value (epoch ms) at the moment it built
   *                    this response. Optional — when omitted we fall back to
   *                    the older heuristic in `_buildCheckpointsForAircraft`.
   */
  pushBackendTrack(
    icao24:      string,
    points:      InterpolatedTrajectoryPoint[],
    tier:        'smoothInterpolated' | 'interpolated',
    quality:     'Poor' | 'Improving' | 'Good' | null = null,
    serverNowMs: number | null = null,
  ): void {
    if (!points.length) return;

    const nowMs    = this.monoNow();
    const existing = this.backendTracks.get(icao24);

    // With a server clock, the server has already chosen the level: always follow it.
    if (existing && serverNowMs === null) {
      const rank = (t: 'smoothInterpolated' | 'interpolated') =>
        t === 'smoothInterpolated' ? 2 : 1;
      if (rank(tier) < rank(existing.tier)) {
        this.debug.info(`[Interp] SKIP downgrade ${icao24}: ${tier} < ${existing.tier}`);
        return;
      }
      if (rank(tier) === rank(existing.tier) && nowMs < existing.fetchedAtMs) {
        this.debug.info(`[Interp] SKIP stale ${icao24}: nowMs < fetchedAtMs`);
        return;
      }
    }

    this.backendTracks.set(icao24, { fetchedAtMs: nowMs, points, tier, quality });

    // If the server clock is known, lock the per-aircraft offset to it so
    // every subsequent tick uses identical alignment (no per-snapshot wobble).
    if (serverNowMs !== null && Number.isFinite(serverNowMs)) {
      this.trackOffsets.set(icao24, nowMs - serverNowMs);
      this.serverAnchoredOffsets.add(icao24);
    }

    if (this.snapshots.length > 0) {
      this._rebuildCheckpointForAircraft(icao24);
    }
  }

  // ─── Unified debug + animation API ──────────────────────────────────────────

  /**
   * Returns the TrackSeries for the given aircraft — the SAME object used
   * internally by getBestVisibleStates (animation loop).
   * The debug overlay MUST call this so both pipelines are identical.
   * Returns null for DR-only aircraft (no backend track cached).
   */
  getBestTrackForDebug(icao24: string): TrackSeries | null {
    return this._getAlignedSeries(icao24);
  }

  /**
   * Returns source metadata for the given aircraft — used by the debug panel
   * to explain why smoothed or fallback is being used.
   */
  getTrackSourceInfo(icao24: string, nowMs: number): TrackSourceInfo {
    const cps     = this.checkpointCache.get(icao24);
    const entry   = this.backendTracks.get(icao24);
    const reasons: string[] = [];

    if (!entry) {
      reasons.push('No backend track cached — using dead-reckoning only');
      return {
        icao24, source: 'deadReckoned', tier: 1, quality: null,
        reasons, coversNow: false, checkpointCount: cps?.length ?? 0,
      };
    }

    const tier   = entry.tier;
    const source = tier === 'smoothInterpolated' ? 'smoothed' : 'interpolated';
    const tNum   = tier === 'smoothInterpolated' ? 3 : 2;

    if (cps && cps.length >= 2) {
      const chainEnd   = cps[cps.length - 1].timeMs;
      const coversNow  = nowMs <= chainEnd + AircraftInterpolationService.EXTRAPOLATION_CAP_MS;
      const backendPct = Math.round(cps.filter(c => c.tier !== 'deadReckoned').length / cps.length * 100);
      reasons.push(`Backend tier: ${tier} (${tNum})`);
      reasons.push(`Quality: ${entry.quality ?? 'unknown'}`);
      reasons.push(`Chain: ${cps.length} checkpoints, ${backendPct}% from backend`);
      if (!coversNow) reasons.push(`⚠ Chain expired — holding last position`);
      return {
        icao24, source, tier: tNum as 1|2|3, quality: entry.quality,
        reasons, coversNow, checkpointCount: cps.length,
      };
    }

    reasons.push(`Backend track cached (${tier}) but checkpoint chain not built yet`);
    return {
      icao24, source, tier: tNum as 1|2|3, quality: entry.quality,
      reasons, coversNow: false, checkpointCount: 0,
    };
  }

  /**
   * Returns the single best visible state for one aircraft at `nowMs`.
   * Convenience wrapper used by the debug panel to compare against
   * the bulk `getBestVisibleStates` result.
   */
  getBestVisibleState(icao24: string, nowMs: number): InterpolatedAircraft | null {
    const all = this.getBestVisibleStates(nowMs);
    return all.find(a => a.icao24 === icao24) ?? null;
  }

  /**
   * THE ANIMATION ENTRY-POINT — replaces getInterpolatedStates() in the loop.
   *
   * TWO-TIME-CONCEPT MODEL
   * ══════════════════════
   * • renderNowMs — the real-time wall-clock driving the animation.
   * • smoothEvalNowMs — the time used to query Tier 3 smooth series
   *   (= renderNowMs - displayDelayMs, the time shown).
   *
   * Tier 3 is a "delayed smooth" pipeline: the backend delivers smoothed
   * tracks that are always behind real-time.  Evaluating at renderNowMs
   * would always land ahead of the series end.  Using smoothEvalNowMs keeps
   * the evaluation aligned with the data.
   *
   * For Tier 2 (interp) and other tiers, evalNowMs = renderNowMs, but a small
   * TRACK_COVERAGE_TOLERANCE_MS clamp is applied: if the evaluation time is
   * only slightly beyond the series end, we clamp to the end rather than
   * reporting a hard coverage failure.
   *
   * UNIFIED GUARANTEE: the position returned here for a Tier-3 aircraft is
   * computed from the exact same series that getBestTrackForDebug() exposes.
   * smoothedUsedCount will be > 0 whenever Tier-3 aircraft are visible.
   *
   * MISMATCH ASSERTION (debug): when a selectedIcao24 is provided, the method
   * computes both the smoothed-series position AND the checkpoint-chain position
   * and checks that they are within 25 m of each other.  If not, it sets
   * pipelinesMismatch=true and logs an ERROR.
   */
  getBestVisibleStates(
    nowMs: number,
    selectedIcao24?: string | null,
  ): InterpolatedAircraft[] {
    if (this.snapshots.length === 0) return [];

    // ── Two-time-concept ────────────────────────────────────────────────────
    // renderNowMs is the wall-clock driving the animation.
    // smoothEvalNowMs is the time at which we sample the Tier 3 smoothed
    // series. The maximum baseline is renderNowMs − displayDelayMs; the per-aircraft
    // helper `_pickSmoothEvalTime` clamps further when the actual series end
    // is fresher.
    const renderNowMs        = nowMs;
    const smoothEvalBaseline = renderNowMs - this.displayDelayMs();
    const TOLERANCE          = AircraftInterpolationService.TRACK_COVERAGE_TOLERANCE_MS;

    const curr    = this.snapshots[this.snapshots.length - 1];
    const result: InterpolatedAircraft[] = [];
    const traces:  TierDecisionTrace[]   = [];
    const handled = new Set<string>();
    let drCount = 0, extrapCount = 0, t3Count = 0, t2Count = 0;
    let smoothedUsed = 0, fallbackUsed = 0;

    this.checkpointCache.forEach((cps, id) => {
      handled.add(id);
      const ac = curr.byId.get(id);
      if (!ac) return;

      const backendEntry  = this.backendTracks.get(id);
      const trackQuality  = backendEntry?.quality ?? null;
      const bestTier      = bestChainTier(cps);

      if (bestTier === 'smoothInterpolated') t3Count++;
      else if (bestTier === 'interpolated')  t2Count++;
      else                                   drCount++;

      // ── Tier-decision instrumentation ─────────────────────────────────────
      const tier3Failures:  TierFailureReason[] = [];
      const tier2Failures:  TierFailureReason[] = [];
      const fallbackReasons: TierFailureReason[] = [];

      // ── Path A: direct interpolation from smoothed TrackSeries ────────────
      //    Tier 3 (smooth delayed): evaluate at the *dynamic* smooth-eval time.
      //    Baseline = renderNowMs − displayDelayMs, but if the series end is fresher we
      //    pull the sample point forward to renderNowMs − (age + 5 s margin).
      //    This minimises the perceptual lag for slow sectors without ever
      //    sampling beyond the available data.
      const series = this._getAlignedSeries(id);
      const smoothEvalNowMs = this._pickSmoothEvalTime(renderNowMs, smoothEvalBaseline, series);
      let usedSmoothed = false;

      if (!backendEntry) {
        // No backend track at all → SmoothTrackMissing
        tier3Failures.push({
          code: 'SmoothTrackMissing',
          message: 'No cached backend track — dead-reckoning only',
        });
      } else if (backendEntry.tier !== 'smoothInterpolated') {
        // Cached track is Tier 2 only → SmoothTrackMissing (never fetched T3)
        tier3Failures.push({
          code: 'SmoothTrackMissing',
          message: 'No Tier 3 (smooth) track cached; only Tier 2 available',
        });
      } else if (!series) {
        // Entry exists but series alignment failed (empty points)
        tier3Failures.push({
          code: 'SmoothInvalidData',
          message: 'Backend track cached but series alignment produced no points',
        });
      } else if (series.pointCount < 2) {
        tier3Failures.push({
          code: 'SmoothInsufficientHistory',
          message: 'Smoothed track has fewer than 2 points',
          details: { pointCount: series.pointCount, minRequired: 2 },
        });
      } else if (smoothEvalNowMs < series.firstWallMs) {
        tier3Failures.push({
          code: 'SmoothNotCoveringNow',
          message: `Smooth evaluated at the display time; eval time is before series start`,
          details: {
            smoothEvalNowMs,
            firstWallMs: series.firstWallMs,
            deltaMs: series.firstWallMs - smoothEvalNowMs,
          },
        });
      } else if (smoothEvalNowMs > series.lastWallMs) {
        // Evaluate using smoothEvalNowMs (= the display time).
        // If still beyond the series end, it's a real stale/coverage problem.
        const ageMs = smoothEvalNowMs - series.lastWallMs;
        const STALE_THRESHOLD_MS = AircraftInterpolationService.STALE_GRACE_MS;
        if (ageMs > STALE_THRESHOLD_MS) {
          tier3Failures.push({
            code: 'SmoothTrackStale',
            message: `Smooth evaluated at the display time; track end too far in the past`,
            details: {
              smoothEvalNowMs,
              lastWallMs: series.lastWallMs,
              ageMs,
              thresholdMs: STALE_THRESHOLD_MS,
            },
          });
        } else {
          tier3Failures.push({
            code: 'SmoothNotCoveringNow',
            message: `Smooth evaluated at the display time; track doesn't cover eval time yet`,
            details: { smoothEvalNowMs, lastWallMs: series.lastWallMs, deltaMs: ageMs },
          });
        }
      }

      // Tier 3 path: sample at smoothEvalNowMs.
      //
      // Marker sits at evalMs = renderNowMs − displayDelayMs. With the backend forward
      // trail extending to ≈ serverNow, the orange section runs from evalMs
      // up to series.lastWallMs, giving look-ahead the animation
      // continuously slides through. The pink/violet "past" portion is what
      // the aircraft has already flown over.
      //
      // Strict removal: when the orange runs out (series.lastWallMs ≤ evalMs,
      // i.e. no track points strictly ahead of the marker), the aircraft is
      // removed from the viewport along with its trail and full-track polylines.
      // No extrapolation past series end — if there's no orange, there's no
      // aircraft. This triggers one display delay after the last
      // backend update for that aircraft.
      //
      // Path B runs only for aircraft that have NO series at all (pure DR).
      if (series) {
        const evalMs = smoothEvalNowMs;

        // Announced by the server, but its first position is still to come.
        if (evalMs < series.firstWallMs) return;

        // No look-ahead → remove aircraft from viewport.
        if (evalMs >= series.lastWallMs) {
          traces.push({
            icao24: id,
            chosenTier: 1,
            attemptedTiers: [3],
            tier3Failures: [{
              code: 'SmoothTrackStale',
              message: 'No look-ahead data (orange empty) — aircraft removed',
              details: { evalMs, lastWallMs: series.lastWallMs },
            }],
            tier2Failures: [],
            fallbackReasons: [],
          });
          return;
        }

        // Catmull-Rom interpolation strictly within the series range.
        const pos = this.holdPositions
          ? heldPositionAt(series.points, evalMs)
          : interpolateSeriesAt(series.points, evalMs, 0);
        if (pos) {
          usedSmoothed = true;
          smoothedUsed++;

          // ── Mismatch assertion (debug-only, selected aircraft only) ────────
          if (selectedIcao24 && id === selectedIcao24 && cps.length >= 2) {
            const cpPos = evalChainFullAt(cps, renderNowMs);
            const dist  = haversineM(pos.lat, pos.lon, cpPos.lat, cpPos.lon);
            if (dist > 25) {
              this.pipelinesMismatch = true;
              this.debug.info(
                `[Pipeline] ⚠ MISMATCH ${id}: smoothed=(${pos.lat.toFixed(5)},${pos.lon.toFixed(5)}) ` +
                `checkpoint=(${cpPos.lat.toFixed(5)},${cpPos.lon.toFixed(5)}) dist=${dist.toFixed(0)}m`
              );
            } else {
              this.pipelinesMismatch = false;
            }
          }

          // heading: central-difference tangent over one checkpoint interval
          const STEP    = AircraftInterpolationService.CHECKPOINT_INTERVAL_MS;
          const prevPos = interpolateSeriesAt(series.points, evalMs - STEP, 0);
          const nextPos = interpolateSeriesAt(series.points, evalMs + STEP, 0);
          const motion  = motionAt(series.points, evalMs, this.holdPositions);
          const heading = this.holdPositions && (motion.headingDeg ?? ac.trueTrack) !== null
            ? (motion.headingDeg ?? ac.trueTrack)!
            : headingFromTangent(prevPos, pos, nextPos, cps, evalMs, id === selectedIcao24 ? 0 : -1);

          traces.push({
            icao24: id, chosenTier: 3, attemptedTiers: [3],
            tier3Failures: [], tier2Failures: [], fallbackReasons: [],
          });

          result.push({
            icao24: id, lat: pos.lat, lon: pos.lon, heading,
            baroAltitude: motion.altM ?? ac.baroAltitude,
            velocity:     motion.speedMs ?? ac.velocity,
            verticalRate: motion.verticalRateMs ?? ac.verticalRate ?? null,
            callsign: ac.callsign, originCountry: ac.originCountry,
            onGround: motion.onGround, isNew: false,
            targetLat: pos.lat, targetLon: pos.lon, alpha: 1,
            trackTier: series.tier, trackQuality,
          });
          return;
        }

        // Series valid but interpolation returned null — treat as expired.
        traces.push({
          icao24: id,
          chosenTier: 1,
          attemptedTiers: [3],
          tier3Failures: [{ code: 'SmoothTrackStale', message: 'Interpolation failed — aircraft removed' }],
          tier2Failures: [],
          fallbackReasons: [],
        });
        return;
      }

      // ── Path B: checkpoint-chain fallback (no series = pure DR) ──────────
      fallbackUsed++;
      if (!usedSmoothed) {
        // Clear any stale mismatch flag for this aircraft
        if (selectedIcao24 && id === selectedIcao24) this.pipelinesMismatch = false;
      }

      // ── Tier 2 (interp) diagnostics ─────────────────────────────────────
      // evalNowMs for Tier 2 = renderNowMs, but with coverage tolerance:
      // if renderNowMs is only slightly past the series end, we don't count that
      // as a real "out of range" failure — the checkpoint builder will clamp.
      if (bestTier !== 'interpolated' && bestTier !== 'smoothInterpolated') {
        // Chain was built without any backend track (DR only)
        if (!backendEntry) {
          tier2Failures.push({
            code: 'InterpTrackMissing',
            message: 'No cached interpolated track — no backend data received yet',
          });
        } else if (backendEntry.points.length < 2) {
          tier2Failures.push({
            code: 'InterpInsufficientPoints',
            message: 'Interpolated track has fewer than 2 points',
            details: { pointCount: backendEntry.points.length, minRequired: 2 },
          });
        } else {
          // Entry existed but checkpoint builder rejected it.
          // Check whether RenderNow is just slightly beyond track end (within tolerance).
          const lastTrackMs  = new Date(backendEntry.points[backendEntry.points.length - 1].timestampUtc).getTime();
          const offset       = this.trackOffsets.get(id) ?? 0;
          const lastWallMs   = lastTrackMs + offset;
          const overshoot    = renderNowMs - lastWallMs;
          if (overshoot > 0 && overshoot <= TOLERANCE) {
            tier2Failures.push({
              code: 'InterpOutOfRange',
              message: `RenderNow is ahead of track end by ${overshoot.toFixed(0)} ms (within tolerance — clamped)`,
              details: { renderNowMs, lastWallMs, overshootMs: overshoot, toleranceMs: TOLERANCE },
            });
          } else if (overshoot > TOLERANCE) {
            tier2Failures.push({
              code: 'InterpOutOfRange',
              message: `RenderNow is ahead of track end by ${overshoot.toFixed(0)} ms (beyond tolerance)`,
              details: { renderNowMs, lastWallMs, overshootMs: overshoot, toleranceMs: TOLERANCE },
            });
          } else {
            tier2Failures.push({
              code: 'InterpOutOfRange',
              message: 'Interpolated track did not cover RenderNow — checkpoint chain not built',
              details: { renderNowMs, lastWallMs },
            });
          }
        }
      } else if (bestTier === 'interpolated' && cps.length < 2) {
        tier2Failures.push({
          code: 'InterpInsufficientPoints',
          message: 'Interpolated checkpoint chain has fewer than 2 points',
          details: { checkpointCount: cps.length },
        });
      }

      // Determine effective chosen tier from chain
      let chosenTier: 1 | 2 | 3;
      if (bestTier === 'smoothInterpolated') chosenTier = 3;
      else if (bestTier === 'interpolated')  chosenTier = 2;
      else {
        chosenTier = 1;
        fallbackReasons.push({
          code: 'FallbackUsedBecauseNoHigherTierAvailable',
          message: 'Dead-reckoning used: no Tier 2 or Tier 3 track available',
        });
      }

      traces.push({
        icao24: id,
        chosenTier,
        attemptedTiers: chosenTier === 2 ? [3, 2] : [3, 2, 1],
        tier3Failures,
        tier2Failures,
        fallbackReasons,
      });

      if (cps.length < 2) {
        const cp = cps[0];
        result.push({
          icao24: id, lat: cp.lat, lon: cp.lon, heading: cp.heading,
          baroAltitude: ac.baroAltitude, velocity: ac.velocity,
          verticalRate: ac.verticalRate ?? null,
          callsign: ac.callsign, originCountry: ac.originCountry,
          onGround: ac.onGround, isNew: true,
          targetLat: cp.lat, targetLon: cp.lon, alpha: 1,
          trackTier: bestTier, trackQuality,
        });
        return;
      }

      const chainEnd = cps[cps.length - 1].timeMs;
      if (renderNowMs > chainEnd + AircraftInterpolationService.EXTRAPOLATION_CAP_MS) {
        extrapCount++;
        const last = cps[cps.length - 1];
        result.push({
          icao24: id, lat: last.lat, lon: last.lon, heading: last.heading,
          baroAltitude: ac.baroAltitude, velocity: ac.velocity,
          verticalRate: ac.verticalRate ?? null,
          callsign: ac.callsign, originCountry: ac.originCountry,
          onGround: ac.onGround, isNew: false,
          targetLat: last.lat, targetLon: last.lon, alpha: 1,
          trackTier: bestTier, trackQuality,
        });
        return;
      }

      let k = cps.length - 2;
      for (let i = 0; i < cps.length - 1; i++) {
        if (renderNowMs >= cps[i].timeMs && renderNowMs < cps[i + 1].timeMs) { k = i; break; }
      }
      k = Math.max(0, Math.min(k, cps.length - 2));

      const cp0   = cps[k];
      const cp1   = cps[k + 1];
      const STEP  = AircraftInterpolationService.CHECKPOINT_INTERVAL_MS;
      const alpha = Math.max(0, Math.min(1, (renderNowMs - cp0.timeMs) / STEP));
      this._lastAlpha = alpha;

      result.push({
        icao24:        id,
        lat:           lerp(cp0.lat, cp1.lat, alpha),
        lon:           lerp(cp0.lon, cp1.lon, alpha),
        heading:       lerpHeading(cp0.heading, cp1.heading, alpha),
        baroAltitude:  ac.baroAltitude,
        velocity:      ac.velocity,
        verticalRate:  ac.verticalRate ?? null,
        callsign:      ac.callsign,
        originCountry: ac.originCountry,
        onGround:      ac.onGround,
        isNew:         false,
        targetLat:     cp1.lat,
        targetLon:     cp1.lon,
        alpha,
        trackTier: bestTier, trackQuality,
      });
    });

    const snapshotAgeS = (renderNowMs - curr.receivedAtMs) / 1000;
    this.tickStats.set({
      stateCount: result.length, avgSnapshotAgeS: snapshotAgeS,
      deadReckonedCount: drCount, extrapolatedCount: extrapCount,
      tier3Count: t3Count, tier2Count: t2Count,
      smoothedUsedCount: smoothedUsed, fallbackUsedCount: fallbackUsed,
    });
    this.pipelineSummary.set(aggregateTierDecisionTraces(traces));
    this.pipelineTimeInfo.set({
      renderNowMs,
      // Debug-panel sees the baseline; the per-aircraft chosen value can vary.
      smoothEvalNowMs: smoothEvalBaseline,
      coverageToleranceMs: TOLERANCE,
    });

    if (++this._tickCount % AircraftInterpolationService.DEBUG_TICK_EVERY === 0) {
      this.debug.tick(
        `[Interp] snaps=${this.snapshots.length} age=${snapshotAgeS.toFixed(1)}s` +
        ` out=${result.length} T3=${t3Count} T2=${t2Count} DR=${drCount}` +
        ` extrap=${extrapCount} smoothed=${smoothedUsed} fallback=${fallbackUsed}` +
        ` renderNow=${renderNowMs} smoothEvalBaseline=${smoothEvalBaseline}`
      );
    }

    return result;
  }

  /**
   * Wall-clock time at which Tier 3 is sampled.
   *
   * Always returns the stable baseline (`renderNowMs − displayDelayMs`).
   * The previous "pull-forward" optimisation tried to minimise lag by sampling
   * at `series.lastWallMs − 5 s` when fresh data was available — but with the
   * forward look-ahead trail now in the backend response, the marker
   * would end up at the very end of the orange section, leaving no visible
   * look-ahead. A fixed lag puts the marker exactly at the orange/pink
   * boundary with the whole delay of orange data ahead.
   *
   * The `series` parameter is kept for API symmetry; it is no longer consulted.
   */
  private _pickSmoothEvalTime(
    _renderNowMs: number,
    baselineMs:   number,
    _series:      TrackSeries | null,
  ): number {
    return baselineMs;
  }

  /**
   * Returns the wall-clock-aligned TrackSeries for `icao24` if one is cached,
   * or null.  Shared by getBestVisibleStates (animation) and getBestTrackForDebug
   * (debug overlay) — both paths read the same data structure.
   */
  private _getAlignedSeries(icao24: string): TrackSeries | null {
    const entry  = this.backendTracks.get(icao24);
    if (!entry || !entry.points.length) return null;
    const offset = this.trackOffsets.get(icao24) ?? 0;
    const pts    = entry.points.map(p => ({
      wallMs: new Date(p.timestampUtc).getTime() + offset,
      lat:    p.lat,
      lon:    p.lon,
      altM:           p.altM,
      headingDeg:     p.headingDeg,
      speedMs:        p.speedMs,
      verticalRateMs: p.verticalRateMs,
      onGround:       p.onGround,
    }));
    if (!pts.length) return null;
    return {
      icao24,
      points:      pts,
      tier:        entry.tier,
      quality:     entry.quality,
      fetchedAtMs: entry.fetchedAtMs,
      firstWallMs: pts[0].wallMs,
      lastWallMs:  pts[pts.length - 1].wallMs,
      pointCount:  pts.length,
    };
  }

  // ─── Checkpoint rebuild ──────────────────────────────────────────────────────

  private _rebuildCheckpoints(): void {
    const curr  = this.snapshots[this.snapshots.length - 1];
    const prev: TimedSnapshot | undefined = this.snapshots[this.snapshots.length - 2];
    const nowMs = this.monoNow();
    let backendUsed = 0, drUsed = 0, rejectedCount = 0;

    curr.byId.forEach((currAc, id) => {
      const result = this._buildCheckpointsForAircraft(id, currAc, prev?.byId.get(id), curr.receivedAtMs, nowMs);
      this.checkpointCache.set(id, result.cps);
      if (result.builtFromBackend) backendUsed++; else drUsed++;
      if (result.rejected) rejectedCount++;
    });

    this.checkpointCache.forEach((_, id) => {
      if (!curr.byId.has(id)) this.checkpointCache.delete(id);
    });

    this.debug.info(
      `[Interp] rebuild: ${curr.byId.size} aircraft, ` +
      `backend=${backendUsed} dr=${drUsed} rejected=${rejectedCount}`
    );
  }

  private _rebuildCheckpointForAircraft(icao24: string): void {
    const curr = this.snapshots[this.snapshots.length - 1];
    const prev = this.snapshots[this.snapshots.length - 2];
    const currAc = curr.byId.get(icao24);
    if (!currAc) return;

    const result = this._buildCheckpointsForAircraft(
      icao24, currAc, prev?.byId.get(icao24), curr.receivedAtMs, this.monoNow()
    );
    this.checkpointCache.set(icao24, result.cps);

    this.debug.info(
      `[Interp] track-driven rebuild ${icao24}: ` +
      `tier=${result.builtFromBackend ? this.backendTracks.get(icao24)?.tier : 'dr'}`
    );
  }

  private _buildCheckpointsForAircraft(
    id:                   string,
    currAc:               AircraftState,
    prevAc:               AircraftState | undefined,
    snapshotReceivedAtMs: number,
    nowMs:                number,
  ): { cps: Checkpoint[]; builtFromBackend: boolean; rejected: boolean } {

    const STEP      = AircraftInterpolationService.CHECKPOINT_INTERVAL_MS;
    const LOOKAHEAD = AircraftInterpolationService.LOOKAHEAD_MS;
    const fwdSteps  = Math.ceil(LOOKAHEAD / STEP);

    let drSeedLat: number, drSeedLon: number, drSeedHeading: number, drSeedSpeed: number;

    const existingChain = this.checkpointCache.get(id);
    if (existingChain && existingChain.length >= 2) {
      const { lat, lon, heading } = evalChainFullAt(existingChain, nowMs);
      drSeedLat = lat; drSeedLon = lon; drSeedHeading = heading;
      drSeedSpeed = currAc.velocity ?? (prevAc?.velocity ?? 0);
    } else if (prevAc && prevAc.latitude != null && prevAc.longitude != null) {
      drSeedLat = prevAc.latitude!; drSeedLon = prevAc.longitude!;
      drSeedHeading = prevAc.trueTrack ?? 0; drSeedSpeed = prevAc.velocity ?? 0;
    } else {
      drSeedLat = currAc.latitude!; drSeedLon = currAc.longitude!;
      drSeedHeading = currAc.trueTrack ?? 0; drSeedSpeed = currAc.velocity ?? 0;
    }

    const distToNew    = haversineM(drSeedLat, drSeedLon, currAc.latitude!, currAc.longitude!);
    let   useNewAnchor = distToNew >= AircraftInterpolationService.STATIONARY_M;
    let   rejected     = false;

    if (useNewAnchor) {
      const dot = bearingDot(drSeedLat, drSeedLon, currAc.latitude!, currAc.longitude!, drSeedHeading);
      if (dot < AircraftInterpolationService.BEHIND_DOT_THRESHOLD) {
        useNewAnchor = false; rejected = true;
        this.debug.info(
          `[Interp] REJECT behind-heading ${id}: dist=${distToNew.toFixed(0)}m ` +
          `dot=${dot.toFixed(2)} hdg=${drSeedHeading.toFixed(0)}°`
        );
      }
    } else {
      rejected = true;
    }

    const cps: Checkpoint[] = [];
    const backendEntry       = this.backendTracks.get(id);
    const horizon            = nowMs - AircraftInterpolationService.TRACK_HORIZON_MS;
    let   builtFromBackend   = false;

    if (backendEntry && backendEntry.points.length >= 2) {
      const pts          = backendEntry.points;
      const lastTrackMs  = new Date(pts[pts.length - 1].timestampUtc).getTime();
      const firstTrackMs = new Date(pts[0].timestampUtc).getTime();
      // ── Store the offset so getBestTrackForDebug uses the SAME alignment ──
      // Prefer the server-clock-anchored offset set by pushBackendTrack(); only
      // fall back to the snapshot-receive heuristic when no anchor exists.
      // See TRACKS_REVIEW.md §3.A11.
      if (!this.serverAnchoredOffsets.has(id)) {
        this.trackOffsets.set(id, snapshotReceivedAtMs - lastTrackMs);
      }
      const offset = this.trackOffsets.get(id) ?? (snapshotReceivedAtMs - lastTrackMs);

      for (let i = 0; i <= fwdSteps; i++) {
        const wallMs  = nowMs + i * STEP;
        const trackMs = wallMs - offset;

        if (trackMs < firstTrackMs || trackMs > lastTrackMs + STEP * 2) break;
        if (trackMs < horizon) continue;

        const pos = interpolateTrackAt(pts, trackMs);
        if (!pos) break;

        const prevPos = interpolateTrackAt(pts, trackMs - STEP);
        const nextPos = interpolateTrackAt(pts, trackMs + STEP);

        let heading: number;
        if (prevPos && nextPos) {
          const d = haversineM(prevPos.lat, prevPos.lon, nextPos.lat, nextPos.lon);
          heading = d > 1
            ? bearingDeg(prevPos.lat, prevPos.lon, nextPos.lat, nextPos.lon)
            : (cps.length > 0 ? cps[cps.length - 1].heading : drSeedHeading);
        } else if (nextPos) {
          const d = haversineM(pos.lat, pos.lon, nextPos.lat, nextPos.lon);
          heading = d > 1
            ? bearingDeg(pos.lat, pos.lon, nextPos.lat, nextPos.lon)
            : (cps.length > 0 ? cps[cps.length - 1].heading : drSeedHeading);
        } else if (cps.length > 0) {
          const prev2 = cps[cps.length - 1];
          const d = haversineM(prev2.lat, prev2.lon, pos.lat, pos.lon);
          heading = d > 1 ? bearingDeg(prev2.lat, prev2.lon, pos.lat, pos.lon) : prev2.heading;
        } else {
          heading = drSeedHeading;
        }

        cps.push({ lat: pos.lat, lon: pos.lon, heading, timeMs: wallMs, tier: backendEntry.tier });
      }

      if (cps.length >= 2) {
        builtFromBackend = true;
      } else {
        cps.length = 0;
      }
    }

    if (!builtFromBackend) {
      const drHeading = useNewAnchor ? (currAc.trueTrack ?? drSeedHeading) : drSeedHeading;
      const drSpeed   = Math.min(useNewAnchor ? (currAc.velocity ?? drSeedSpeed) : drSeedSpeed, 350);
      let finalHdg    = drHeading;
      if (useNewAnchor && distToNew > AircraftInterpolationService.STATIONARY_M) {
        finalHdg = blendHeading(drHeading, bearingDeg(drSeedLat, drSeedLon, currAc.latitude!, currAc.longitude!), 0.30);
      }
      for (let i = 0; i <= fwdSteps; i++) {
        const elapsed = i * STEP;
        const dr = i === 0
          ? { lat: drSeedLat, lon: drSeedLon }
          : deadReckon(drSeedLat, drSeedLon, finalHdg, drSpeed, elapsed);
        cps.push({ lat: dr.lat, lon: dr.lon, heading: finalHdg, timeMs: nowMs + elapsed, tier: 'deadReckoned' });
      }
    } else if (cps.length <= fwdSteps) {
      const lastCp  = cps[cps.length - 1];
      const drSpeed = Math.min(useNewAnchor ? (currAc.velocity ?? drSeedSpeed) : drSeedSpeed, 350);
      for (let i = cps.length; i <= fwdSteps; i++) {
        const elapsed = (i - (cps.length - 1)) * STEP;
        const dr = deadReckon(lastCp.lat, lastCp.lon, lastCp.heading, drSpeed, elapsed);
        cps.push({ lat: dr.lat, lon: dr.lon, heading: lastCp.heading, timeMs: lastCp.timeMs + elapsed, tier: 'deadReckoned' });
      }
    }

    // Heading smoothing on the checkpoint chain (the old bidirectional EMA in
    // smoothChainHeadings) was a workaround for linear position interpolation
    // producing kinks at every checkpoint. With centripetal Catmull-Rom on the
    // smoothed-series path, heading is derived per-frame from the spline
    // tangent, which is C1 by construction — no separate filter needed.
    // The DR-fallback path doesn't benefit from EMA either (DR is straight
    // ahead), so we drop the smoothing pass entirely.
    return { cps, builtFromBackend, rejected };
  }

  // ─── Frame interpolation ─────────────────────────────────────────────────────

  getInterpolatedStates(nowMs: number): InterpolatedAircraft[] {
    if (this.snapshots.length === 0) return [];

    const curr    = this.snapshots[this.snapshots.length - 1];
    const result: InterpolatedAircraft[] = [];
    const handled = new Set<string>();
    let drCount = 0, extrapCount = 0, t3Count = 0, t2Count = 0;

    this.checkpointCache.forEach((cps, id) => {
      handled.add(id);
      const ac = curr.byId.get(id);
      if (!ac) return;

      const bestTier     = bestChainTier(cps);
      const backendEntry = this.backendTracks.get(id);
      const trackQuality = bestTier !== 'deadReckoned' ? (backendEntry?.quality ?? null) : null;

      if (bestTier === 'smoothInterpolated') t3Count++;
      else if (bestTier === 'interpolated')  t2Count++;
      else                                   drCount++;

      if (cps.length < 2) {
        const cp = cps[0];
        result.push({
          icao24: id, lat: cp.lat, lon: cp.lon, heading: cp.heading,
          baroAltitude: ac.baroAltitude, velocity: ac.velocity,
          verticalRate: ac.verticalRate ?? null,
          callsign: ac.callsign, originCountry: ac.originCountry,
          onGround: ac.onGround, isNew: true,
          targetLat: cp.lat, targetLon: cp.lon, alpha: 1,
          trackTier: bestTier, trackQuality,
        });
        return;
      }

      const chainEnd = cps[cps.length - 1].timeMs;
      if (nowMs > chainEnd + AircraftInterpolationService.EXTRAPOLATION_CAP_MS) {
        extrapCount++;
        const last = cps[cps.length - 1];
        result.push({
          icao24: id, lat: last.lat, lon: last.lon, heading: last.heading,
          baroAltitude: ac.baroAltitude, velocity: ac.velocity,
          verticalRate: ac.verticalRate ?? null,
          callsign: ac.callsign, originCountry: ac.originCountry,
          onGround: ac.onGround, isNew: false,
          targetLat: last.lat, targetLon: last.lon, alpha: 1,
          trackTier: bestTier, trackQuality,
        });
        return;
      }

      let k = cps.length - 2;
      for (let i = 0; i < cps.length - 1; i++) {
        if (nowMs >= cps[i].timeMs && nowMs < cps[i + 1].timeMs) { k = i; break; }
      }
      k = Math.max(0, Math.min(k, cps.length - 2));

      const cp0   = cps[k];
      const cp1   = cps[k + 1];
      const STEP  = AircraftInterpolationService.CHECKPOINT_INTERVAL_MS;
      const alpha = Math.max(0, Math.min(1, (nowMs - cp0.timeMs) / STEP));
      this._lastAlpha = alpha;

      result.push({
        icao24:        id,
        lat:           lerp(cp0.lat, cp1.lat, alpha),
        lon:           lerp(cp0.lon, cp1.lon, alpha),
        heading:       lerpHeading(cp0.heading, cp1.heading, alpha),
        baroAltitude:  ac.baroAltitude,
        velocity:      ac.velocity,
        verticalRate:  ac.verticalRate ?? null,
        callsign:      ac.callsign,
        originCountry: ac.originCountry,
        onGround:      ac.onGround,
        isNew:         false,
        targetLat:     cp1.lat,
        targetLon:     cp1.lon,
        alpha,
        trackTier: bestTier, trackQuality,
      });
    });

    if (this.snapshots.length >= 2) {
      const prev        = this.snapshots[this.snapshots.length - 2];
      const staleCutoff = nowMs - AircraftInterpolationService.STALE_GRACE_MS;
      prev.byId.forEach((prevAc, id) => {
        if (handled.has(id)) return;
        if (prev.receivedAtMs < staleCutoff) return;
        if (prevAc.latitude == null || prevAc.longitude == null) return;
        drCount++;
        result.push({
          icao24: id, lat: prevAc.latitude!, lon: prevAc.longitude!,
          heading: prevAc.trueTrack ?? 0,
          baroAltitude: prevAc.baroAltitude, velocity: prevAc.velocity,
          verticalRate: prevAc.verticalRate ?? null,
          callsign: prevAc.callsign, originCountry: prevAc.originCountry,
          onGround: prevAc.onGround, isNew: false,
          targetLat: prevAc.latitude!, targetLon: prevAc.longitude!, alpha: 1,
          trackTier: 'deadReckoned', trackQuality: null,
        });
      });
    }

    const snapshotAgeS = (nowMs - curr.receivedAtMs) / 1000;
    this.tickStats.set({
      stateCount: result.length, avgSnapshotAgeS: snapshotAgeS,
      deadReckonedCount: drCount, extrapolatedCount: extrapCount,
      tier3Count: t3Count, tier2Count: t2Count,
      // getInterpolatedStates is the legacy fallback path — smoothed counts
      // are tracked in getBestVisibleStates (the animation entry-point).
      smoothedUsedCount: 0, fallbackUsedCount: result.length,
    });

    if (++this._tickCount % AircraftInterpolationService.DEBUG_TICK_EVERY === 0) {
      this.debug.tick(
        `[Interp/legacy] snaps=${this.snapshots.length} age=${snapshotAgeS.toFixed(1)}s` +
        ` out=${result.length} T3=${t3Count} T2=${t2Count} DR=${drCount}` +
        ` extrap=${extrapCount} α=${this._lastAlpha.toFixed(3)}`
      );
    }

    return result;
  }

  getFuturePositions(states: InterpolatedAircraft[], aheadMs: number): FuturePosition[] {
    const nowMs = this.monoNow();
    return states
      .filter(a => !a.onGround && (a.velocity ?? 0) > 10)
      .map(a => {
        const cps = this.checkpointCache.get(a.icao24);
        if (cps && cps.length >= 2) {
          const { lat, lon, heading } = evalChainFullAt(cps, nowMs + aheadMs);
          return { icao24: a.icao24, callsign: a.callsign, lat, lon, heading, aheadMs };
        }
        const dr = deadReckon(a.lat, a.lon, a.heading, a.velocity ?? 0, aheadMs);
        return { icao24: a.icao24, callsign: a.callsign, lat: dr.lat, lon: dr.lon, heading: a.heading, aheadMs };
      });
  }

  reset(): void {
    this.snapshots.length = 0;
    this.checkpointCache.clear();
    this.backendTracks.clear();
    this.trackOffsets.clear();
    this.serverAnchoredOffsets.clear();
    this._tickCount = 0;
    this._lastAlpha = 0;
    this.trailBuffer.clear();
    this.lastSnapshotStats = null;
    this.debug.info('[Interpolation] reset');
  }

  recordTrailPoint(icao24: string, lat: number, lon: number, nowMs: number): void {
    const cutoff = nowMs - AircraftInterpolationService.TRAIL_WINDOW_MS;
    let pts = this.trailBuffer.get(icao24);
    if (!pts) { pts = []; this.trailBuffer.set(icao24, pts); }
    pts.push({ lat, lon, recordedAtMs: nowMs });
    let s = 0;
    while (s < pts.length && pts[s].recordedAtMs < cutoff) s++;
    if (s > 0) pts.splice(0, s);
    if (pts.length > AircraftInterpolationService.TRAIL_MAX) {
      pts.splice(0, pts.length - AircraftInterpolationService.TRAIL_MAX);
    }
  }

  getTrailPoints(icao24: string, nowMs: number, lat: number, lon: number,
                 windowMs = AircraftInterpolationService.TRAIL_WINDOW_MS): TrailPoint[] {
    const cutoff = nowMs - windowMs;
    const stored = this.trailBuffer.get(icao24) ?? [];
    const pts    = stored.filter(p => p.recordedAtMs >= cutoff);
    pts.push({ lat, lon, recordedAtMs: nowMs });
    return pts;
  }

  getCurrentSnapshotPositions(): Map<string, { lat: number; lon: number }> {
    const out = new Map<string, { lat: number; lon: number }>();
    this.checkpointCache.forEach((cps, id) => {
      if (cps.length >= 2) out.set(id, { lat: cps[1].lat, lon: cps[1].lon });
    });
    return out;
  }

  getPreviousSnapshotPositions(): Map<string, { lat: number; lon: number }> {
    if (this.snapshots.length < 2) return new Map();
    const prev = this.snapshots[this.snapshots.length - 2];
    const out  = new Map<string, { lat: number; lon: number }>();
    prev.byId.forEach((a, id) => {
      if (a.latitude != null && a.longitude != null)
        out.set(id, { lat: a.latitude!, lon: a.longitude! });
    });
    return out;
  }
}

// ── Pure math helpers ──────────────────────────────────────────────────────────

/** Re-export under the historical name so call sites in this file stay readable. */
const lerpHeading = lerpHeadingShared;
const blendHeading = lerpHeadingShared;

function deadReckon(
  lat: number, lon: number,
  headingDeg: number, speedMs: number,
  elapsedMs: number
): { lat: number; lon: number } {
  if (speedMs <= 0 || elapsedMs <= 0) return { lat, lon };
  const R  = 6_371_000;
  const s  = elapsedMs / 1000;
  const hr = (headingDeg * Math.PI) / 180;
  const lr = (lat        * Math.PI) / 180;
  const dLat = (speedMs * Math.cos(hr) * s) / R;
  const dLon = (speedMs * Math.sin(hr) * s) / (R * Math.cos(lr));
  return { lat: lat + (dLat * 180) / Math.PI, lon: lon + (dLon * 180) / Math.PI };
}

function bearingDot(
  lat1: number, lon1: number,
  lat2: number, lon2: number,
  headingDeg: number
): number {
  const bearing = bearingDeg(lat1, lon1, lat2, lon2);
  const delta   = ((bearing - headingDeg + 540) % 360) - 180;
  return Math.cos((delta * Math.PI) / 180);
}

function evalChainFullAt(cps: Checkpoint[], nowMs: number): { lat: number; lon: number; heading: number } {
  if (cps.length === 0) return { lat: 0, lon: 0, heading: 0 };
  if (cps.length === 1) return { lat: cps[0].lat, lon: cps[0].lon, heading: cps[0].heading };

  if (nowMs >= cps[cps.length - 1].timeMs) {
    const last = cps[cps.length - 1];
    return { lat: last.lat, lon: last.lon, heading: last.heading };
  }
  if (nowMs <= cps[0].timeMs) {
    return { lat: cps[0].lat, lon: cps[0].lon, heading: cps[0].heading };
  }

  let k = cps.length - 2;
  for (let i = 0; i < cps.length - 1; i++) {
    if (nowMs >= cps[i].timeMs && nowMs < cps[i + 1].timeMs) { k = i; break; }
  }
  k = Math.max(0, Math.min(k, cps.length - 2));

  const cp0   = cps[k];
  const cp1   = cps[k + 1];
  const span  = cp1.timeMs - cp0.timeMs;
  const alpha = span > 0 ? Math.max(0, Math.min(1, (nowMs - cp0.timeMs) / span)) : 0;
  return {
    lat:     lerp(cp0.lat, cp1.lat, alpha),
    lon:     lerp(cp0.lon, cp1.lon, alpha),
    heading: lerpHeading(cp0.heading, cp1.heading, alpha),
  };
}

function interpolateTrackAt(
  pts: InterpolatedTrajectoryPoint[], trackMs: number
): { lat: number; lon: number } | null {
  if (!pts.length) return null;
  const firstMs = new Date(pts[0].timestampUtc).getTime();
  const lastMs  = new Date(pts[pts.length - 1].timestampUtc).getTime();
  if (trackMs < firstMs || trackMs > lastMs) return null;

  let lo = 0, hi = pts.length - 2;
  while (lo < hi) {
    const mid   = (lo + hi) >> 1;
    const midMs = new Date(pts[mid + 1].timestampUtc).getTime();
    if (midMs < trackMs) lo = mid + 1; else hi = mid;
  }
  const a   = pts[lo];
  const b   = pts[lo + 1] ?? pts[lo];
  const aMs = new Date(a.timestampUtc).getTime();
  const bMs = new Date(b.timestampUtc).getTime();
  const span = bMs - aMs;
  const t   = span > 0 ? Math.max(0, Math.min(1, (trackMs - aMs) / span)) : 0;
  return { lat: lerp(a.lat, b.lat, t), lon: lerp(a.lon, b.lon, t) };
}

function bestChainTier(cps: Checkpoint[]): 'smoothInterpolated' | 'interpolated' | 'deadReckoned' {
  let best: 'smoothInterpolated' | 'interpolated' | 'deadReckoned' = 'deadReckoned';
  for (const cp of cps) {
    if (cp.tier === 'smoothInterpolated') return 'smoothInterpolated';
    if (cp.tier === 'interpolated') best = 'interpolated';
  }
  return best;
}

// `smoothChainHeadings` (bidirectional EMA on the checkpoint chain) was
// removed in slice B (TRACKS_REVIEW.md I2). Heading is now derived from the
// centripetal Catmull-Rom tangent for the Tier-3 path; the checkpoint chain
// is only used as a DR fallback where straight-ahead heading is the right
// answer by definition.

/**
 * Evaluate a wall-clock-aligned TrackSeries at `wallMs`.
 *
 * Uses **centripetal Catmull-Rom** (α = 0.5) over the four points bracketing
 * `wallMs`. Centripetal parameterisation avoids the cusps and self-loops that
 * uniform Catmull-Rom produces at noisy or unevenly-spaced samples (e.g. an
 * aircraft briefly lingering near a waypoint), while still passing exactly
 * through every input point.
 *
 * At segment boundaries the curve is C1 (continuous tangent), so the marker
 * no longer "kinks" every 4 s the way it did with linear interpolation.
 * Heading derived from the tangent of this curve is also continuous → no
 * separate heading smoother required.
 *
 * Fast path: when fewer than 4 points are available, fall back to the
 * previous linear interpolation — there is not enough context to fit a curve.
 *
 * Returns null outside the series range.
 */
function interpolateSeriesAt(
  pts:              Array<{ wallMs: number; lat: number; lon: number }>,
  wallMs:           number,
  extrapolateCapMs: number = 0,
): { lat: number; lon: number } | null {
  if (!pts.length) return null;
  if (wallMs < pts[0].wallMs) return null;

  const lastMs = pts[pts.length - 1].wallMs;
  if (wallMs > lastMs) {
    const overshoot = wallMs - lastMs;
    if (extrapolateCapMs <= 0 || overshoot > extrapolateCapMs) return null;
    // Linear extrapolation from the last segment's tangent.
    const p1    = pts[pts.length - 1];
    const p0    = pts.length >= 2 ? pts[pts.length - 2] : p1;
    const segMs = p1.wallMs - p0.wallMs;
    if (segMs <= 0) return { lat: p1.lat, lon: p1.lon };
    const frac = overshoot / segMs;
    return { lat: p1.lat + (p1.lat - p0.lat) * frac, lon: p1.lon + (p1.lon - p0.lon) * frac };
  }

  // Binary search for the segment containing wallMs (between pts[lo] and pts[lo+1])
  let lo = 0, hi = pts.length - 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid + 1].wallMs < wallMs) lo = mid + 1; else hi = mid;
  }
  const i1 = lo;
  const i2 = lo + 1;
  const p1 = pts[i1];
  const p2 = pts[i2] ?? p1;
  const span = p2.wallMs - p1.wallMs;
  if (span <= 0) return { lat: p1.lat, lon: p1.lon };

  // Centripetal Catmull-Rom needs four control points (p0, p1, p2, p3) where
  // the curve runs from p1 to p2. Clamp p0/p3 to the array bounds.
  const p0 = i1 > 0 ? pts[i1 - 1] : p1;
  const p3 = i2 < pts.length - 1 ? pts[i2 + 1] : p2;

  const t = Math.max(0, Math.min(1, (wallMs - p1.wallMs) / span));
  return {
    lat: centripetalCatmullRom(p0.lat, p1.lat, p2.lat, p3.lat, t),
    lon: centripetalCatmullRom(p0.lon, p1.lon, p2.lon, p3.lon, t),
  };
}

/**
 * Altitude, speed and vertical rate at `wallMs`, from the segment of the track that contains it.
 * A sample shown as received (`held`), or on the ground, keeps its own values until the next one.
 */
export function motionAt(pts: SeriesPoint[], wallMs: number, held: boolean): {
  altM: number | null; speedMs: number | null; verticalRateMs: number | null;
  headingDeg: number | null; onGround: boolean;
} {
  let i = 0;
  while (i + 1 < pts.length && pts[i + 1].wallMs <= wallMs) i++;
  const a = pts[i], b = pts[i + 1];
  const onGround = a.onGround ?? false;
  if (held || onGround || !b) {
    return {
      altM: a.altM ?? null, speedMs: a.speedMs ?? null, verticalRateMs: a.verticalRateMs ?? null,
      headingDeg: a.headingDeg ?? null, onGround,
    };
  }
  const seconds = (b.wallMs - a.wallMs) / 1000;
  const known   = a.altM != null && b.altM != null;
  return {
    altM:           known ? lerp(a.altM!, b.altM!, (wallMs - a.wallMs) / 1000 / seconds) : a.altM ?? b.altM ?? null,
    speedMs:        haversineM(a.lat, a.lon, b.lat, b.lon) / seconds,
    verticalRateMs: known ? (b.altM! - a.altM!) / seconds : null,
    headingDeg:     null,
    onGround,
  };
}

export function heldPositionAt(
  pts:    Array<{ wallMs: number; lat: number; lon: number }>,
  wallMs: number,
): { lat: number; lon: number } | null {
  let held: { lat: number; lon: number } | null = null;
  for (const p of pts) {
    if (p.wallMs > wallMs) break;
    held = { lat: p.lat, lon: p.lon };
  }
  return held;
}

/**
 * One-dimensional centripetal Catmull-Rom evaluator.
 *
 * Knot spacing uses √Δ (α = 0.5) instead of the uniform Δ (α = 0) variant.
 * This is the variant the literature recommends for noisy real-world data —
 * uniform Catmull-Rom can overshoot dramatically when consecutive samples are
 * close together.
 *
 * Reference: Catmull, E.; Rom, R. (1974). "A class of local interpolating
 * splines", in *Computer Aided Geometric Design*, with α = 0.5 (centripetal)
 * as analysed by Yuksel, Schaefer & Keyser, "Parameterization and Applications
 * of Catmull-Rom Curves" (2011).
 */
function centripetalCatmullRom(
  p0: number, p1: number, p2: number, p3: number,
  t:  number,
): number {
  // Use the absolute value of the segment between adjacent samples as a
  // pseudo-arc-length proxy. The α = 0.5 weighting falls out of the √Δ term.
  const d01 = Math.max(Math.sqrt(Math.abs(p1 - p0)), 1e-6);
  const d12 = Math.max(Math.sqrt(Math.abs(p2 - p1)), 1e-6);
  const d23 = Math.max(Math.sqrt(Math.abs(p3 - p2)), 1e-6);

  // Tangents at p1 and p2 (non-uniform Catmull-Rom form).
  const m1 = ((p1 - p0) / d01 - (p2 - p0) / (d01 + d12) + (p2 - p1) / d12) * d12;
  const m2 = ((p2 - p1) / d12 - (p3 - p1) / (d12 + d23) + (p3 - p2) / d23) * d12;

  // Hermite basis on [0, 1].
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 =  2 * t3 - 3 * t2 + 1;
  const h10 =      t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 =      t3 -     t2;

  return h00 * p1 + h10 * m1 + h01 * p2 + h11 * m2;
}

/**
 * Derive a heading from the central-difference tangent of a TrackSeries.
 * Falls back to the checkpoint-chain heading when neighbours are unavailable.
 *
 * @param prevPos  Position one CHECKPOINT_INTERVAL_MS before nowMs (or null)
 * @param pos      Position at nowMs
 * @param nextPos  Position one CHECKPOINT_INTERVAL_MS after nowMs (or null)
 * @param cps      Checkpoint chain fallback
 * @param nowMs    Current wall-clock ms
 * @param _hint    Unused; reserved for future use
 */
function headingFromTangent(
  prevPos: { lat: number; lon: number } | null,
  pos:     { lat: number; lon: number },
  nextPos: { lat: number; lon: number } | null,
  cps:     Checkpoint[],
  nowMs:   number,
  _hint:   number,
): number {
  if (prevPos && nextPos) {
    const d = haversineM(prevPos.lat, prevPos.lon, nextPos.lat, nextPos.lon);
    if (d > 1) return bearingDeg(prevPos.lat, prevPos.lon, nextPos.lat, nextPos.lon);
  }
  if (nextPos) {
    const d = haversineM(pos.lat, pos.lon, nextPos.lat, nextPos.lon);
    if (d > 1) return bearingDeg(pos.lat, pos.lon, nextPos.lat, nextPos.lon);
  }
  if (prevPos) {
    const d = haversineM(prevPos.lat, prevPos.lon, pos.lat, pos.lon);
    if (d > 1) return bearingDeg(prevPos.lat, prevPos.lon, pos.lat, pos.lon);
  }
  // Last resort: evaluate the checkpoint chain heading at nowMs
  if (cps.length >= 2) return evalChainFullAt(cps, nowMs).heading;
  return cps[0]?.heading ?? 0;
}


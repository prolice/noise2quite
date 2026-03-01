import { Injectable, inject } from '@angular/core';
import { AircraftState } from '../../../core/models/traffic.models';
import { InterpolatedTrajectoryPoint } from '../../../core/models/trajectory.models';
import { DebugPanelService } from '../../../core/services/debug-panel.service';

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
}

export interface FuturePosition {
  icao24:   string;
  callsign: string | null;
  lat:      number;
  lon:      number;
  heading:  number;
  aheadMs:  number;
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
 * AircraftInterpolationService — tier-aware checkpoint-based smooth animation
 *
 * PRIORITY ORDER FOR CHECKPOINT BUILDING
 * ═══════════════════════════════════════
 * 1. Smooth Interpolated (Tier 3) — Gaussian+Chaikin pre-smoothed 4 s backend points
 * 2. Interpolated         (Tier 2) — Raw-valid 4 s backend points
 * 3. Dead-reckoning       (Tier 0) — Computed from last known heading/speed
 *
 * When backend track points are available, each checkpoint in the chain is
 * positioned exactly on a backend 4-second grid point, and its heading is
 * derived from the bearing to the NEXT backend point — giving smooth, physically
 * correct heading transitions that follow the actual flight path.
 *
 * HEADING SMOOTHING
 * ═════════════════
 * Within each 4-second inter-checkpoint segment the heading is linearly
 * interpolated (lerpHeading) from cp[k].heading → cp[k+1].heading.
 * Because consecutive cp headings are derived from the track geometry,
 * a turn appears as a gradual arc across multiple segments rather than
 * an instantaneous snap.
 *
 * VISUAL CONTINUITY
 * ═════════════════
 * On every rebuild the existing chain is evaluated at nowMs and used as
 * CP[0] (seed) so the aircraft icon never jumps regardless of which tier
 * is used.  Backend track points are mapped onto wall-clock time by
 * aligning the track's last point with the snapshot's receivedAtMs.
 */
@Injectable({ providedIn: 'root' })
export class AircraftInterpolationService {

  private readonly debug = inject(DebugPanelService);

  private readonly snapshots: TimedSnapshot[] = [];
  private static readonly MAX_SNAPSHOTS = 8;

  private readonly checkpointCache = new Map<string, Checkpoint[]>();
  private readonly trailBuffer     = new Map<string, TrailPoint[]>();

  /** icao24 → latest backend track (Tier 3 preferred, Tier 2 fallback). */
  private readonly backendTracks   = new Map<string, BackendTrackEntry>();

  static readonly TRAIL_WINDOW_MS        = 90_000;
  private static readonly TRAIL_MAX      = 300;
  static readonly CHECKPOINT_INTERVAL_MS = 4_000;

  /** Lookahead from seed — must exceed one full poll interval (~15 s). */
  private static readonly LOOKAHEAD_MS   = 60_000;

  /** Positions closer than this (metres) are treated as stationary. */
  private static readonly STATIONARY_M   = 50;

  /**
   * Backend track points older than this relative to the seed time are
   * discarded — we only use the recent portion of the track for animation.
   * 10 min matches the track fetch window in TrafficService (10 * 60 * 1000).
   */
  private static readonly TRACK_HORIZON_MS = 10 * 60 * 1000; // 10 min

  /**
   * If the dot-product of (unit heading vector) · (unit delta-to-new-point
   * vector) is below this threshold the new ADS-B anchor point is considered
   * "behind" and is rejected.
   */
  private static readonly BEHIND_DOT_THRESHOLD = -0.34;

  private static readonly STALE_GRACE_MS   = 30_000;
  private static readonly DEBUG_TICK_EVERY = 10;

  private _tickCount = 0;
  private _lastAlpha = 0;
  get currentAlpha(): number { return this._lastAlpha; }
  readonly isDelayedMode = true;
  setDelayedMode(_: boolean): void { /* always delayed */ }

  // ─── Public API ─────────────────────────────────────────────────────────────

  /**
   * Push a new traffic snapshot (called by TrafficService on each 15 s poll).
   */
  pushSnapshot(timestampMs: number, aircraft: AircraftState[]): void {
    const last = this.snapshots[this.snapshots.length - 1];
    if (last && timestampMs <= last.timestampMs) return;

    const snap: TimedSnapshot = {
      timestampMs,
      receivedAtMs: Date.now(),
      byId: new Map(
        aircraft
          .filter(a => a.latitude != null && a.longitude != null)
          .map(a => [a.icao24, a])
      ),
    };

    this.snapshots.push(snap);
    if (this.snapshots.length > AircraftInterpolationService.MAX_SNAPSHOTS) {
      this.snapshots.splice(0, this.snapshots.length - AircraftInterpolationService.MAX_SNAPSHOTS);
    }

    if (this.snapshots.length >= 2) {
      this._rebuildCheckpoints();
    }
  }

  /**
   * Push a fresh backend track for one aircraft (called by TrafficService
   * after each poll, for every visible aircraft).
   *
   * TIER UPGRADE POLICY
   * ═══════════════════
   * A cached entry is only replaced when the incoming data is of equal or
   * higher tier.  This prevents a Tier-2 fallback (returned after a Tier-3
   * request failed) from downgrading an already-cached Tier-3 entry.
   *
   *   smoothInterpolated (3) > interpolated (2) > (nothing)
   *
   * @param icao24   Aircraft identifier.
   * @param points   4-second interpolated points, sorted ascending by timestampUtc.
   * @param tier     Which backend tier these points come from.
   * @param quality  Overall track quality reported by the backend.
   */
  pushBackendTrack(
    icao24:  string,
    points:  InterpolatedTrajectoryPoint[],
    tier:    'smoothInterpolated' | 'interpolated',
    quality: 'Poor' | 'Improving' | 'Good' | null = null
  ): void {
    if (!points.length) return;

    // Capture the wall-clock time once at the top so it is consistent
    // between the staleness guard and the backendTracks.set call.
    const nowMs    = Date.now();
    const existing = this.backendTracks.get(icao24);

    if (existing) {
      const tierRank = (t: 'smoothInterpolated' | 'interpolated') =>
        t === 'smoothInterpolated' ? 2 : 1;

      // Reject if the incoming tier is LOWER than what we already have cached.
      if (tierRank(tier) < tierRank(existing.tier)) {
        this.debug.info(
          `[Interp] pushBackendTrack SKIP downgrade for ${icao24}: ` +
          `incoming=${tier} < cached=${existing.tier}`
        );
        return;
      }

      // For equal tier, reject out-of-order (stale) HTTP responses:
      // if nowMs < existing.fetchedAtMs the current call started before the
      // previously-stored response — discard it.
      if (tierRank(tier) === tierRank(existing.tier) &&
          nowMs < existing.fetchedAtMs) {
        this.debug.info(
          `[Interp] pushBackendTrack SKIP stale for ${icao24}: ` +
          `incoming=${tier} nowMs=${nowMs} < cached.fetchedAtMs=${existing.fetchedAtMs}`
        );
        return;
      }
    }

    this.backendTracks.set(icao24, {
      fetchedAtMs: nowMs,
      points,
      tier,
      quality,
    });

    // ── Immediately rebuild checkpoints for this aircraft ──────────────────
    if (this.snapshots.length >= 2) {
      this._rebuildCheckpointForAircraft(icao24);
    }
  }

  // ─── Checkpoint rebuild ──────────────────────────────────────────────────────

  /**
   * Rebuild checkpoints for ALL aircraft in the current snapshot.
   * Called on every new snapshot push.
   */
  private _rebuildCheckpoints(): void {
    const prev = this.snapshots[this.snapshots.length - 2];
    const curr = this.snapshots[this.snapshots.length - 1];
    const nowMs = Date.now();

    let rejectedCount = 0;
    let backendUsed   = 0;
    let drUsed        = 0;

    curr.byId.forEach((currAc, id) => {
      const prevAc = prev.byId.get(id);
      const result = this._buildCheckpointsForAircraft(id, currAc, prevAc, curr.receivedAtMs, nowMs);
      this.checkpointCache.set(id, result.cps);
      if (result.builtFromBackend) backendUsed++; else drUsed++;
      rejectedCount += result.rejected ? 1 : 0;
    });

    // Remove cache entries for aircraft absent from current snapshot
    this.checkpointCache.forEach((_, id) => {
      if (!curr.byId.has(id)) this.checkpointCache.delete(id);
    });

    this.debug.info(
      `[Interp] rebuild: ${curr.byId.size} aircraft, ` +
      `backend=${backendUsed} dr=${drUsed} rejected=${rejectedCount}`
    );
  }

  /**
   * Rebuild checkpoints for a SINGLE aircraft immediately after its fresh
   * backend track arrives.  This is the key fix: track HTTP responses land
   * 100–500 ms after the snapshot (and its checkpoint rebuild), so without
   * this the high-quality data would not be used until the next 15-second poll.
   */
  private _rebuildCheckpointForAircraft(icao24: string): void {
    const curr = this.snapshots[this.snapshots.length - 1];
    const prev = this.snapshots[this.snapshots.length - 2];

    const currAc = curr.byId.get(icao24);
    if (!currAc) return; // aircraft not in current snapshot — skip

    const prevAc = prev?.byId.get(icao24);
    const nowMs  = Date.now();

    const result = this._buildCheckpointsForAircraft(icao24, currAc, prevAc, curr.receivedAtMs, nowMs);
    this.checkpointCache.set(icao24, result.cps);

    this.debug.info(
      `[Interp] track-driven rebuild ${icao24}: ` +
      `tier=${result.builtFromBackend ? this.backendTracks.get(icao24)?.tier : 'dr'}`
    );
  }

  /**
   * Core per-aircraft checkpoint builder.  Shared by _rebuildCheckpoints (all)
   * and _rebuildCheckpointForAircraft (single, track-driven).
   */
  private _buildCheckpointsForAircraft(
    id:              string,
    currAc:          import('../../../core/models/traffic.models').AircraftState,
    prevAc:          import('../../../core/models/traffic.models').AircraftState | undefined,
    snapshotReceivedAtMs: number,
    nowMs:           number,
  ): { cps: Checkpoint[]; builtFromBackend: boolean; rejected: boolean } {

    const STEP      = AircraftInterpolationService.CHECKPOINT_INTERVAL_MS;
    const LOOKAHEAD = AircraftInterpolationService.LOOKAHEAD_MS;
    const fwdSteps  = Math.ceil(LOOKAHEAD / STEP);

    // ── Step 1: dead-reckoned visual seed (continuity + DR fallback) ─────────
    let drSeedLat:     number;
    let drSeedLon:     number;
    let drSeedHeading: number;
    let drSeedSpeed:   number;

    const existingChain = this.checkpointCache.get(id);
    if (existingChain && existingChain.length >= 2) {
      const { lat, lon, heading } = evalChainFullAt(existingChain, nowMs);
      drSeedLat     = lat;
      drSeedLon     = lon;
      drSeedHeading = heading;
      drSeedSpeed   = currAc.velocity ?? (prevAc?.velocity ?? 0);
    } else if (prevAc && prevAc.latitude != null && prevAc.longitude != null) {
      drSeedLat     = prevAc.latitude!;
      drSeedLon     = prevAc.longitude!;
      drSeedHeading = prevAc.trueTrack ?? 0;
      drSeedSpeed   = prevAc.velocity  ?? 0;
    } else {
      drSeedLat     = currAc.latitude!;
      drSeedLon     = currAc.longitude!;
      drSeedHeading = currAc.trueTrack ?? 0;
      drSeedSpeed   = currAc.velocity  ?? 0;
    }

    // ── Step 2: validate ADS-B anchor (for DR fallback only) ─────────────────
    const distToNew    = haversineM(drSeedLat, drSeedLon, currAc.latitude!, currAc.longitude!);
    let   useNewAnchor = distToNew >= AircraftInterpolationService.STATIONARY_M;
    let   rejected     = false;

    if (useNewAnchor) {
      const dot = bearingDot(drSeedLat, drSeedLon, currAc.latitude!, currAc.longitude!, drSeedHeading);
      if (dot < AircraftInterpolationService.BEHIND_DOT_THRESHOLD) {
        useNewAnchor = false;
        rejected     = true;
        this.debug.info(
          `[Interp] REJECT behind-heading for ${id}: ` +
          `dist=${distToNew.toFixed(0)}m dot=${dot.toFixed(2)} hdg=${drSeedHeading.toFixed(0)}°`
        );
      }
    } else {
      rejected = true;
    }

    // ── Step 3: build checkpoint chain ────────────────────────────────────────
    // PRIORITY: Smooth Interpolated (T3) → Interpolated (T2) → Dead-reckoned
    //
    // Backend track timestamps are mapped onto wall-clock time by aligning the
    // track's LAST point to snapshotReceivedAtMs.
    const cps: Checkpoint[]  = [];
    const backendEntry        = this.backendTracks.get(id);
    const horizon             = nowMs - AircraftInterpolationService.TRACK_HORIZON_MS;
    let   builtFromBackend    = false;

    if (backendEntry && backendEntry.points.length >= 2) {
      const trackPts     = backendEntry.points;
      const lastTrackMs  = new Date(trackPts[trackPts.length - 1].timestampUtc).getTime();
      const firstTrackMs = new Date(trackPts[0].timestampUtc).getTime();
      const offset       = snapshotReceivedAtMs - lastTrackMs;

      for (let i = 0; i <= fwdSteps; i++) {
        const wallMs  = nowMs + i * STEP;
        const trackMs = wallMs - offset;

        if (trackMs < firstTrackMs || trackMs > lastTrackMs + STEP * 2) break;
        if (trackMs < horizon) continue;

        const pos = interpolateTrackAt(trackPts, trackMs);
        if (!pos) break;

        let heading: number;
        if (cps.length === 0) {
          const nextTrackMs = trackMs + STEP;
          const nextPos     = nextTrackMs <= lastTrackMs
            ? interpolateTrackAt(trackPts, nextTrackMs)
            : null;
          if (nextPos) {
            const d = haversineM(pos.lat, pos.lon, nextPos.lat, nextPos.lon);
            heading = d > 1 ? bearingDeg(pos.lat, pos.lon, nextPos.lat, nextPos.lon) : drSeedHeading;
          } else {
            heading = drSeedHeading;
          }
        } else {
          const prevCp = cps[cps.length - 1];
          const d      = haversineM(prevCp.lat, prevCp.lon, pos.lat, pos.lon);
          heading      = d > 1 ? bearingDeg(prevCp.lat, prevCp.lon, pos.lat, pos.lon) : prevCp.heading;
        }

        cps.push({ lat: pos.lat, lon: pos.lon, heading, timeMs: wallMs, tier: backendEntry.tier });
      }

      if (cps.length >= 2) {
        builtFromBackend = true;
      } else {
        cps.length = 0;
      }
    }

    // ── Full dead-reckoning (no backend track) ────────────────────────────────
    if (!builtFromBackend) {
      const drHeading  = useNewAnchor ? (currAc.trueTrack ?? drSeedHeading) : drSeedHeading;
      const drSpeed    = useNewAnchor ? (currAc.velocity  ?? drSeedSpeed)   : drSeedSpeed;
      let finalHeading = drHeading;
      if (useNewAnchor && distToNew > AircraftInterpolationService.STATIONARY_M) {
        const bearingToNew = bearingDeg(drSeedLat, drSeedLon, currAc.latitude!, currAc.longitude!);
        finalHeading = blendHeading(drHeading, bearingToNew, 0.30);
      }
      for (let i = 0; i <= fwdSteps; i++) {
        const elapsed = i * STEP;
        const dr      = i === 0
          ? { lat: drSeedLat, lon: drSeedLon }
          : deadReckon(drSeedLat, drSeedLon, finalHeading, drSpeed, elapsed);
        cps.push({ lat: dr.lat, lon: dr.lon, heading: finalHeading, timeMs: nowMs + elapsed, tier: 'deadReckoned' });
      }
    } else if (cps.length <= fwdSteps) {
      // ── Partial backend: extend tail with dead-reckoning ───────────────────
      const lastCp  = cps[cps.length - 1];
      const drSpeed = useNewAnchor ? (currAc.velocity ?? drSeedSpeed) : drSeedSpeed;
      for (let i = cps.length; i <= fwdSteps; i++) {
        const elapsed = (i - (cps.length - 1)) * STEP;
        const dr      = deadReckon(lastCp.lat, lastCp.lon, lastCp.heading, drSpeed, elapsed);
        cps.push({ lat: dr.lat, lon: dr.lon, heading: lastCp.heading, timeMs: lastCp.timeMs + elapsed, tier: 'deadReckoned' });
      }
    }

    smoothChainHeadings(cps);

    return { cps, builtFromBackend, rejected };
  }

  // ─── Frame interpolation ─────────────────────────────────────────────────────

  getInterpolatedStates(nowMs: number): InterpolatedAircraft[] {
    if (this.snapshots.length === 0) return [];

    const curr   = this.snapshots[this.snapshots.length - 1];
    const result: InterpolatedAircraft[] = [];
    const handled = new Set<string>();

    this.checkpointCache.forEach((cps, id) => {
      handled.add(id);
      const ac = curr.byId.get(id);
      if (!ac) return;

      // Determine best tier used in this aircraft's chain
      const bestTier    = bestChainTier(cps);
      const backendEntry = this.backendTracks.get(id);
      const trackQuality = bestTier !== 'deadReckoned' ? (backendEntry?.quality ?? null) : null;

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

      // Find checkpoint pair straddling nowMs
      let k = cps.length - 2;
      for (let i = 0; i < cps.length - 1; i++) {
        if (nowMs >= cps[i].timeMs && nowMs < cps[i + 1].timeMs) {
          k = i; break;
        }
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

    // Stale grace — aircraft gone from current snapshot
    if (this.snapshots.length >= 2) {
      const prev        = this.snapshots[this.snapshots.length - 2];
      const staleCutoff = nowMs - AircraftInterpolationService.STALE_GRACE_MS;
      prev.byId.forEach((prevAc, id) => {
        if (handled.has(id)) return;
        if (prev.receivedAtMs < staleCutoff) return;
        if (prevAc.latitude == null || prevAc.longitude == null) return;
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

    // Debug tick
    if (++this._tickCount % AircraftInterpolationService.DEBUG_TICK_EVERY === 0) {
      const t1   = curr.receivedAtMs;
      const fwdS = ((nowMs - t1) / 1000).toFixed(1);
      this.debug.tick(
        `[Interp] snaps=${this.snapshots.length} t1+${fwdS}s` +
        ` cps=${this.checkpointCache.size} out=${result.length}` +
        ` α=${this._lastAlpha.toFixed(3)}`
      );
    }

    return result;
  }

  /**
   * Returns the future position for each aircraft by walking forward along its
   * checkpoint chain by exactly `aheadMs`.
   *
   * Priority: uses backend-track checkpoints when available (Tier 3 → 2),
   * otherwise falls back to dead-reckoning from the current heading/speed.
   */
  getFuturePositions(states: InterpolatedAircraft[], aheadMs: number): FuturePosition[] {
    const nowMs = Date.now();
    return states
      .filter(a => !a.onGround && (a.velocity ?? 0) > 10)
      .map(a => {
        const cps = this.checkpointCache.get(a.icao24);
        if (cps && cps.length >= 2) {
          // Walk the chain forward by aheadMs from nowMs
          const targetMs = nowMs + aheadMs;
          const { lat, lon, heading } = evalChainFullAt(cps, targetMs);
          return { icao24: a.icao24, callsign: a.callsign, lat, lon, heading, aheadMs };
        }
        // Fallback: pure dead-reckoning
        const dr = deadReckon(a.lat, a.lon, a.heading, a.velocity ?? 0, aheadMs);
        return { icao24: a.icao24, callsign: a.callsign, lat: dr.lat, lon: dr.lon, heading: a.heading, aheadMs };
      });
  }

  reset(): void {
    this.snapshots.length = 0;
    this.checkpointCache.clear();
    this.backendTracks.clear();
    this._tickCount = 0;
    this._lastAlpha = 0;
    this.trailBuffer.clear();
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
    const cutoff  = nowMs - windowMs;
    const stored  = this.trailBuffer.get(icao24) ?? [];
    const pts     = stored.filter(p => p.recordedAtMs >= cutoff);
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

function lerp(a: number, b: number, t: number): number { return a + t * (b - a); }

function lerpHeading(h0: number, h1: number, t: number): number {
  const delta = ((h1 - h0 + 540) % 360) - 180;
  return (h0 + t * delta + 360) % 360;
}

function blendHeading(h0: number, h1: number, t: number): number {
  return lerpHeading(h0, h1, t);
}

function deadReckon(
  lat: number, lon: number,
  headingDeg: number, speedMs: number,
  elapsedMs: number
): { lat: number; lon: number } {
  if (speedMs <= 0 || elapsedMs <= 0) return { lat, lon };
  const EARTH_R  = 6_371_000;
  const elapsedS = elapsedMs / 1000;
  const trackRad = (headingDeg * Math.PI) / 180;
  const latRad   = (lat        * Math.PI) / 180;
  const dLat     = (speedMs * Math.cos(trackRad) * elapsedS) / EARTH_R;
  const dLon     = (speedMs * Math.sin(trackRad) * elapsedS) / (EARTH_R * Math.cos(latRad));
  return { lat: lat + (dLat * 180) / Math.PI, lon: lon + (dLon * 180) / Math.PI };
}

function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R  = 6_371_000;
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δφ = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ = ((lon2 - lon1) * Math.PI) / 180;
  const a  = Math.sin(Δφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const φ1  = (lat1 * Math.PI) / 180;
  const φ2  = (lat2 * Math.PI) / 180;
  const Δλ  = ((lon2 - lon1) * Math.PI) / 180;
  const y   = Math.sin(Δλ) * Math.cos(φ2);
  const x   = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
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

/**
 * Evaluate a checkpoint chain at an arbitrary `nowMs` and return
 * the interpolated (lat, lon, heading).
 */
function evalChainFullAt(
  cps:   Checkpoint[],
  nowMs: number,
  _step?: number
): { lat: number; lon: number; heading: number } {
  if (cps.length === 0) return { lat: 0, lon: 0, heading: 0 };
  if (cps.length === 1) return { lat: cps[0].lat, lon: cps[0].lon, heading: cps[0].heading };

  // Clamp to last pair if beyond chain end
  if (nowMs >= cps[cps.length - 1].timeMs) {
    const last = cps[cps.length - 1];
    return { lat: last.lat, lon: last.lon, heading: last.heading };
  }
  // Clamp to first pair if before chain start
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

/**
 * Linearly interpolate a backend track at an arbitrary trackMs timestamp.
 * Returns null if the timestamp is outside the track bounds.
 */
function interpolateTrackAt(
  pts:     InterpolatedTrajectoryPoint[],
  trackMs: number
): { lat: number; lon: number } | null {
  if (!pts.length) return null;

  const firstMs = new Date(pts[0].timestampUtc).getTime();
  const lastMs  = new Date(pts[pts.length - 1].timestampUtc).getTime();
  if (trackMs < firstMs || trackMs > lastMs) return null;

  // Binary-search for the bracketing segment
  let lo = 0, hi = pts.length - 2;
  while (lo < hi) {
    const mid  = (lo + hi) >> 1;
    const midMs = new Date(pts[mid + 1].timestampUtc).getTime();
    if (midMs < trackMs) lo = mid + 1; else hi = mid;
  }
  const a   = pts[lo];
  const b   = pts[lo + 1] ?? pts[lo];
  const aMs = new Date(a.timestampUtc).getTime();
  const bMs = new Date(b.timestampUtc).getTime();
  const span = bMs - aMs;
  const t   = span > 0 ? Math.max(0, Math.min(1, (trackMs - aMs) / span)) : 0;

  return {
    lat: lerp(a.lat, b.lat, t),
    lon: lerp(a.lon, b.lon, t),
  };
}

/**
 * Returns the highest-priority tier present in a checkpoint chain.
 * Priority: smoothInterpolated > interpolated > deadReckoned.
 */
function bestChainTier(cps: Checkpoint[]): 'smoothInterpolated' | 'interpolated' | 'deadReckoned' {
  let best: 'smoothInterpolated' | 'interpolated' | 'deadReckoned' = 'deadReckoned';
  for (const cp of cps) {
    if (cp.tier === 'smoothInterpolated') return 'smoothInterpolated';
    if (cp.tier === 'interpolated') best = 'interpolated';
  }
  return best;
}

/**
 * Apply a lightweight exponential smoothing pass to the heading values in a
 * checkpoint chain.  This prevents jarring heading snaps when geometry-derived
 * bearings change abruptly between adjacent 4-second grid points.
 *
 * α = 0.35 → moderate smoothing; large enough to round tight turns, small
 * enough to preserve genuine heading changes within ~3–4 checkpoints.
 */
function smoothChainHeadings(cps: Checkpoint[]): void {
  if (cps.length < 3) return;
  const α = 0.35;
  // Forward pass
  for (let i = 1; i < cps.length; i++) {
    cps[i].heading = lerpHeading(cps[i - 1].heading, cps[i].heading, α);
  }
  // Backward pass for symmetry (bidirectional smoothing)
  for (let i = cps.length - 2; i >= 0; i--) {
    cps[i].heading = lerpHeading(cps[i + 1].heading, cps[i].heading, α);
  }
}

import { Injectable, inject } from '@angular/core';
import { AircraftState } from '../../../core/models/traffic.models';
import { DebugPanelService } from '../../../core/services/debug-panel.service';

// ── Trail support ──────────────────────────────────────────────────────────────

/** One position record stored in the per-aircraft trail ring-buffer. */
export interface TrailPoint {
  lat:         number;
  lon:         number;
  /** Wall-clock ms when this position was recorded (Date.now()). */
  recordedAtMs: number;
}

// ── Internal snapshot model ────────────────────────────────────────────────────

/** A timestamped snapshot of aircraft states held by the interpolation service. */
export interface TimedSnapshot {
  /** UTC milliseconds representing when this data was captured (from backend). */
  timestampMs: number;
  /** Wall-clock time (Date.now()) when this snapshot was received by the client. */
  receivedAtMs: number;
  /** Aircraft indexed by icao24 for O(1) lookup during interpolation. */
  byId: Map<string, AircraftState>;
}

// ── Checkpoint (4-second sub-step) ────────────────────────────────────────────

/**
 * A dead-reckoned intermediate position between two ADS-B snapshots.
 * Generated every 4 seconds between the prev and curr snapshot positions.
 */
export interface Checkpoint {
  lat:     number;
  lon:     number;
  heading: number;
  /** Wall-clock ms this checkpoint corresponds to (prev.receivedAtMs + n * 4000). */
  timeMs:  number;
}

// ── Interpolated state ─────────────────────────────────────────────────────────

/** Interpolated position emitted to the map on every animation frame. */
export interface InterpolatedAircraft {
  icao24:        string;
  lat:           number;
  lon:           number;
  heading:       number;
  baroAltitude:  number | null;
  velocity:      number | null;
  callsign:      string | null;
  originCountry: string | null;
  onGround:      boolean;
  /** True when the aircraft appeared only in the latest snapshot (no prior position). */
  isNew:         boolean;
  /**
   * The NEXT 4-second checkpoint the aircraft is animating toward.
   * Used by the debug overlay to show the immediate target dot.
   */
  targetLat:     number;
  targetLon:     number;
  /**
   * Current animation alpha [0..1] between the current and next 4-second checkpoint.
   * 0 = at current checkpoint, 1 = at next checkpoint.
   */
  alpha: number;
}

/** Dead-reckoned future position used by the debug "+15 s" overlay. */
export interface FuturePosition {
  icao24:   string;
  callsign: string | null;
  lat:      number;
  lon:      number;
  heading:  number;
  aheadMs:  number;
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * AircraftInterpolationService
 *
 * ── Architecture ─────────────────────────────────────────────────────────────
 *
 * The system ALWAYS operates in delayed mode (≥ 60 s offset from ADS-B real-time).
 * Live mode is intentionally NOT supported.
 *
 * ── Checkpoint-based animation ───────────────────────────────────────────────
 *
 * Between two consecutive ADS-B snapshots (S₀ at t0, S₁ at t1) we generate
 * a chain of CHECKPOINT positions spaced exactly CHECKPOINT_INTERVAL_MS (4 s) apart,
 * dead-reckoned from S₀ using each aircraft's heading + speed:
 *
 *   CP[0] = S₀  position          (t = t0 + 0  * 4000)
 *   CP[1] = DR(S₀, 4 s)          (t = t0 + 1  * 4000)
 *   CP[2] = DR(S₀, 8 s)          (t = t0 + 2  * 4000)
 *   …
 *   CP[n] ≈ S₁ position          (t = t0 + n  * 4000 ≈ t1)
 *
 * The animation sweeps from CP[k] → CP[k+1] in exactly 4 seconds, giving:
 *   alpha = (nowMs − tCP[k]) / CHECKPOINT_INTERVAL_MS
 *
 * This guarantees perfectly-timed, smooth motion: an aircraft with speed v
 * advances exactly v * 4 m every 4 seconds on screen, consistent with how
 * fast it physically moves.
 *
 * ── Min/max checkpoint window ────────────────────────────────────────────────
 *   • The minimum lookahead is CHECKPOINT_MIN (7–8 checkpoints ≈ 30 s).
 *     Before we have enough history we hold the aircraft at its first known position.
 *   • The maximum lookahead is CHECKPOINT_MAX (15 checkpoints = 60 s).
 *
 * ── Stale grace ──────────────────────────────────────────────────────────────
 *   Aircraft missing from the current snapshot are held at their last
 *   checkpoint for STALE_GRACE_MS then removed.
 */
@Injectable({ providedIn: 'root' })
export class AircraftInterpolationService {

  private readonly debug = inject(DebugPanelService);

  // ── Snapshot ring-buffer (keeps last MAX_SNAPSHOTS entries) ─────────────
  private readonly snapshots: TimedSnapshot[] = [];
  private static readonly MAX_SNAPSHOTS = 8;   // 8 × ~15 s = ~2 min history

  /**
   * Per-aircraft checkpoint chain.
   * Key = icao24.  Value = array of checkpoints spanning the current
   * animation window (prev-snapshot → curr-snapshot, 4-second steps).
   * Rebuilt whenever a new snapshot pair arrives.
   */
  private readonly checkpointCache = new Map<string, Checkpoint[]>();

  /**
   * Per-aircraft position history used to draw flight trails.
   * Key = icao24.  Chronological order (oldest first).
   * Points older than TRAIL_WINDOW_MS are pruned on every push.
   */
  private readonly trailBuffer = new Map<string, TrailPoint[]>();

  /** How far back the trail extends (90 seconds). */
  static readonly TRAIL_WINDOW_MS = 90_000;

  /** Maximum number of trail points stored per aircraft. */
  private static readonly TRAIL_MAX_POINTS = 300;

  /** The spacing between animation checkpoints (4 seconds). */
  static readonly CHECKPOINT_INTERVAL_MS = 4_000;

  /**
   * How far ahead of the latest snapshot we extend the checkpoint chain
   * using dead-reckoning. Must be > one full poll interval (15 s) so the
   * animation never runs out of checkpoints between polls.
   * Set to 60 s = 15 checkpoints ahead of t1.
   */
  private static readonly LOOKAHEAD_MS = 60_000;

  /** Minimum number of checkpoints before t1 (history). */
  private static readonly CHECKPOINT_MIN = 4;

  /** Maximum number of checkpoints in the full chain (history + lookahead). */
  private static readonly CHECKPOINT_MAX = 30;

  /** Grace period before a missing aircraft is removed (ms). */
  private static readonly STALE_GRACE_MS = 30_000;

  /** Throttle debug ticks – log every Nth frame only. */
  private _tickCount = 0;
  private static readonly DEBUG_TICK_EVERY = 10;

  /** Exposed for the debug panel. */
  private _lastAlpha = 0;
  get currentAlpha(): number { return this._lastAlpha; }

  // ─── Always-delayed (no live mode) ──────────────────────────────────────
  /** Always true — live mode is intentionally removed. */
  readonly isDelayedMode = true;

  // ─── Public API ─────────────────────────────────────────────────────────────

  /** No-op kept for compatibility — mode is always delayed. */
  setDelayedMode(_delayed: boolean): void { /* always delayed */ }

  /**
   * Feed a new snapshot into the ring-buffer.
   * Called every time the polling loop receives a backend response.
   *
   * `timestampMs` must be the server-side capture time (UTC ms) so that
   * out-of-order responses can be rejected.
   */
  pushSnapshot(timestampMs: number, aircraft: AircraftState[]): void {
    // Reject snapshots that are not strictly newer than the most recent one.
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

    // Trim to MAX_SNAPSHOTS
    if (this.snapshots.length > AircraftInterpolationService.MAX_SNAPSHOTS) {
      this.snapshots.splice(0, this.snapshots.length - AircraftInterpolationService.MAX_SNAPSHOTS);
    }

    // Rebuild checkpoint chains whenever we have at least two snapshots
    if (this.snapshots.length >= 2) {
      this._rebuildCheckpoints();
    }
  }

  /**
   * Rebuild the per-aircraft checkpoint chains from the two most-recent snapshots.
   *
   * The chain covers three zones:
   *   Zone A  [t0 … t1]   — history: dead-reckoned from prevAc every 4 s,
   *                          last point snapped to currAc for accuracy.
   *   Zone B  [t1 … t1+LOOKAHEAD_MS]  — future: dead-reckoned from currAc
   *                          every 4 s so the animation never runs out of
   *                          checkpoints between polls.
   *
   * `nowMs` will always fall somewhere in Zone B (just received snapshot →
   * next poll in ~15 s) so there is always a valid [CP[k], CP[k+1]] pair and
   * the aircraft moves continuously.
   */
  private _rebuildCheckpoints(): void {
    const prev = this.snapshots[this.snapshots.length - 2];
    const curr = this.snapshots[this.snapshots.length - 1];

    const t0   = prev.receivedAtMs;
    const t1   = curr.receivedAtMs;
    const span = Math.max(t1 - t0, 1);

    const STEP     = AircraftInterpolationService.CHECKPOINT_INTERVAL_MS;
    const LOOKAHEAD = AircraftInterpolationService.LOOKAHEAD_MS;

    // Number of 4-second steps in the historical window [t0, t1]
    const histSteps = Math.max(1, Math.round(span / STEP));
    // Number of 4-second steps in the lookahead window [t1, t1+LOOKAHEAD]
    const fwdSteps  = Math.ceil(LOOKAHEAD / STEP);

    curr.byId.forEach((currAc, id) => {
      const prevAc = prev.byId.get(id);
      const cps: Checkpoint[] = [];

      if (!prevAc || prevAc.latitude == null || prevAc.longitude == null
                  || currAc.latitude == null || currAc.longitude == null) {
        // New aircraft — no history, only future dead-reckoning from curr position
        for (let i = 0; i <= fwdSteps; i++) {
          const elapsed = i * STEP;
          const dr = i === 0
            ? { lat: currAc.latitude!, lon: currAc.longitude! }
            : deadReckon(currAc.latitude!, currAc.longitude!,
                         currAc.trueTrack ?? 0, currAc.velocity ?? 0, elapsed);
          cps.push({ lat: dr.lat, lon: dr.lon, heading: currAc.trueTrack ?? 0, timeMs: t1 + elapsed });
        }
        this.checkpointCache.set(id, cps);
        return;
      }

      // ── Zone A: history from prevAc at t0 → currAc at t1 ─────────────
      for (let i = 0; i <= histSteps; i++) {
        const elapsed = i * STEP;
        const t       = t0 + elapsed;
        let lat: number, lon: number, heading: number;

        if (i === 0) {
          lat = prevAc.latitude!; lon = prevAc.longitude!; heading = prevAc.trueTrack ?? 0;
        } else if (i === histSteps) {
          // Snap to actual ADS-B position
          lat = currAc.latitude!; lon = currAc.longitude!; heading = currAc.trueTrack ?? 0;
        } else {
          const dr = deadReckon(prevAc.latitude!, prevAc.longitude!,
                                prevAc.trueTrack ?? 0, prevAc.velocity ?? 0, elapsed);
          lat = dr.lat; lon = dr.lon; heading = prevAc.trueTrack ?? 0;
        }
        cps.push({ lat, lon, heading, timeMs: t });
      }

      // ── Zone B: future dead-reckoning from currAc at t1 ───────────────
      // CP[histSteps] is already currAc at t1 — start future from step 1.
      for (let i = 1; i <= fwdSteps; i++) {
        const elapsed = i * STEP;
        const dr = deadReckon(currAc.latitude!, currAc.longitude!,
                              currAc.trueTrack ?? 0, currAc.velocity ?? 0, elapsed);
        cps.push({ lat: dr.lat, lon: dr.lon, heading: currAc.trueTrack ?? 0, timeMs: t1 + elapsed });
      }

      this.checkpointCache.set(id, cps);
    });

    // Remove stale cache entries for aircraft not in current snapshot
    this.checkpointCache.forEach((_, id) => {
      if (!curr.byId.has(id)) this.checkpointCache.delete(id);
    });

    const nowMs  = Date.now();
    const fwdEnd = (t1 + LOOKAHEAD - nowMs) / 1000;
    this.debug.info(
      `[Interp] checkpoints rebuilt: ${curr.byId.size} aircraft, ` +
      `hist=${histSteps}×4s fwd=${fwdSteps}×4s (lookahead +${fwdEnd.toFixed(0)}s from now)`
    );
  }

  /**
   * Record one visual position into the trail ring-buffer for an aircraft.
   * Called from the animation loop with the current interpolated position.
   */
  recordTrailPoint(icao24: string, lat: number, lon: number, nowMs: number): void {
    const cutoff = nowMs - AircraftInterpolationService.TRAIL_WINDOW_MS;
    const maxPts = AircraftInterpolationService.TRAIL_MAX_POINTS;

    let pts = this.trailBuffer.get(icao24);
    if (!pts) { pts = []; this.trailBuffer.set(icao24, pts); }

    pts.push({ lat, lon, recordedAtMs: nowMs });

    let start = 0;
    while (start < pts.length && pts[start].recordedAtMs < cutoff) start++;
    if (start > 0) pts.splice(0, start);

    if (pts.length > maxPts) pts.splice(0, pts.length - maxPts);
  }

  /**
   * Returns smoothly-interpolated aircraft positions at `nowMs`.
   *
   * Finds which 4-second checkpoint pair [CP[k], CP[k+1]] straddles `nowMs`
   * and linearly interpolates between them:
   *
   *   alpha = (nowMs − CP[k].timeMs) / 4000
   *   pos   = lerp(CP[k], CP[k+1], alpha)
   *
   * Since the chain always extends LOOKAHEAD_MS beyond the latest snapshot,
   * nowMs will always fall within a valid pair — guaranteeing continuous motion.
   */
  getInterpolatedStates(nowMs: number): InterpolatedAircraft[] {
    if (this.snapshots.length === 0) return [];

    const curr    = this.snapshots[this.snapshots.length - 1];
    const result: InterpolatedAircraft[] = [];
    const handled = new Set<string>();

    this.checkpointCache.forEach((cps, id) => {
      handled.add(id);
      const ac = curr.byId.get(id);
      if (!ac) return;

      // Need at least 2 checkpoints to interpolate
      if (cps.length < 2) {
        // Single checkpoint — snap to it
        const cp = cps[0];
        result.push({
          icao24: id, lat: cp.lat, lon: cp.lon, heading: cp.heading,
          baroAltitude: ac.baroAltitude, velocity: ac.velocity,
          callsign: ac.callsign, originCountry: ac.originCountry,
          onGround: ac.onGround, isNew: true,
          targetLat: cp.lat, targetLon: cp.lon, alpha: 1,
        });
        return;
      }

      // Binary search for the checkpoint pair straddling nowMs.
      // Start at the end (most likely zone for nowMs = "just received snapshot + Δt").
      let k = cps.length - 2;
      for (let i = 0; i < cps.length - 1; i++) {
        if (nowMs >= cps[i].timeMs && nowMs < cps[i + 1].timeMs) {
          k = i;
          break;
        }
      }
      k = Math.max(0, Math.min(k, cps.length - 2));

      const cp0  = cps[k];
      const cp1  = cps[k + 1];
      const STEP = AircraftInterpolationService.CHECKPOINT_INTERVAL_MS;
      let alpha  = (nowMs - cp0.timeMs) / STEP;
      alpha      = Math.max(0, Math.min(1, alpha));
      this._lastAlpha = alpha;

      result.push({
        icao24:        id,
        lat:           lerp(cp0.lat, cp1.lat, alpha),
        lon:           lerp(cp0.lon, cp1.lon, alpha),
        heading:       lerpHeading(cp0.heading, cp1.heading, alpha),
        baroAltitude:  ac.baroAltitude,
        velocity:      ac.velocity,
        callsign:      ac.callsign,
        originCountry: ac.originCountry,
        onGround:      ac.onGround,
        isNew:         false,
        targetLat:     cp1.lat,
        targetLon:     cp1.lon,
        alpha,
      });
    });

    // Stale grace: aircraft that vanished from current snapshot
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
          callsign: prevAc.callsign, originCountry: prevAc.originCountry,
          onGround: prevAc.onGround, isNew: false,
          targetLat: prevAc.latitude!, targetLon: prevAc.longitude!, alpha: 1,
        });
      });
    }

    // ── Debug tick (throttled) ───────────────────────────────────────────
    if (++this._tickCount % AircraftInterpolationService.DEBUG_TICK_EVERY === 0) {
      const t1    = curr.receivedAtMs;
      const t1Age = ((nowMs - t1) / 1000).toFixed(1);
      // Estimate how far into the future nowMs is from t1
      const fwdS  = ((nowMs - t1) / 1000).toFixed(1);
      this.debug.tick(
        `[Interp] snaps=${this.snapshots.length} t1+${fwdS}s` +
        ` cps=${this.checkpointCache.size} out=${result.length}` +
        ` α=${this._lastAlpha.toFixed(3)} t1-age=${t1Age}s`
      );
    }

    return result;
  }

  /**
   * Returns dead-reckoned future positions for all currently visible airborne
   * aircraft at `nowMs + aheadMs`. Used by the debug "+15 s" overlay.
   */
  getFuturePositions(
    currentStates: InterpolatedAircraft[],
    aheadMs: number
  ): FuturePosition[] {
    return currentStates
      .filter(a => !a.onGround && a.velocity != null && (a.velocity > 10))
      .map(a => {
        const dr = deadReckon(a.lat, a.lon, a.heading, a.velocity ?? 0, aheadMs);
        return { icao24: a.icao24, callsign: a.callsign, lat: dr.lat, lon: dr.lon, heading: a.heading, aheadMs };
      });
  }

  /** Clear all state (e.g. when traffic is disabled). */
  reset(): void {
    this.snapshots.length = 0;
    this.checkpointCache.clear();
    this._tickCount = 0;
    this._lastAlpha = 0;
    this.trailBuffer.clear();
    this.debug.info('[Interpolation] reset');
  }

  /**
   * Returns the ordered trail positions for one aircraft over the last
   * `windowMs` milliseconds (oldest → newest).
   */
  getTrailPoints(
    icao24:     string,
    nowMs:      number,
    currentLat: number,
    currentLon: number,
    windowMs    = AircraftInterpolationService.TRAIL_WINDOW_MS
  ): TrailPoint[] {
    const cutoff  = nowMs - windowMs;
    const stored  = this.trailBuffer.get(icao24);
    const filtered = stored ? stored.filter(p => p.recordedAtMs >= cutoff) : [];
    filtered.push({ lat: currentLat, lon: currentLon, recordedAtMs: nowMs });
    return filtered;
  }

  /**
   * Returns the NEXT checkpoint for each aircraft.
   * Used by the debug overlay to draw the cyan target dot.
   */
  getCurrentSnapshotPositions(): Map<string, { lat: number; lon: number }> {
    const result = new Map<string, { lat: number; lon: number }>();
    this.checkpointCache.forEach((cps, id) => {
      if (cps.length >= 2) {
        result.set(id, { lat: cps[1].lat, lon: cps[1].lon });
      }
    });
    return result;
  }

  getPreviousSnapshotPositions(): Map<string, { lat: number; lon: number }> {
    if (this.snapshots.length < 2) return new Map();
    const prev = this.snapshots[this.snapshots.length - 2];
    const result = new Map<string, { lat: number; lon: number }>();
    prev.byId.forEach((a, id) => {
      if (a.latitude != null && a.longitude != null) {
        result.set(id, { lat: a.latitude!, lon: a.longitude! });
      }
    });
    return result;
  }
}

// ── Pure math helpers ──────────────────────────────────────────────────────────

function lerp(a: number, b: number, t: number): number { return a + t * (b - a); }

function lerpHeading(h0: number, h1: number, t: number): number {
  let delta = ((h1 - h0 + 540) % 360) - 180;
  return (h0 + t * delta + 360) % 360;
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
  const dLat = (speedMs * Math.cos(trackRad) * elapsedS) / EARTH_R;
  const dLon = (speedMs * Math.sin(trackRad) * elapsedS) / (EARTH_R * Math.cos(latRad));
  return { lat: lat + (dLat * 180) / Math.PI, lon: lon + (dLon * 180) / Math.PI };
}


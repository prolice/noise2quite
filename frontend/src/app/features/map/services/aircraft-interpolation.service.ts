import { Injectable, inject } from '@angular/core';
import { AircraftState } from '../../../core/models/traffic.models';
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
}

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
 * AircraftInterpolationService — checkpoint-based smooth animation
 *
 * KEY DESIGN DECISIONS
 * ════════════════════
 *
 * 1. PURE DEAD-RECKONING CHAIN
 *    The animation chain is always built by dead-reckoning forward from the
 *    best known "visual seed" position using the aircraft's reported heading
 *    and speed.  Every checkpoint is exactly STEP ms after the previous one.
 *
 * 2. ADS-B ANCHOR VALIDATION
 *    When a new OpenSky snapshot arrives, the reported position for an aircraft
 *    is validated before it is used to correct the dead-reckoned path:
 *
 *      a) Stationary check — if the new position is within STATIONARY_THRESHOLD_M
 *         of the previous one the aircraft has not actually moved (GPS noise,
 *         repeated state from OpenSky).  The new position is DISCARDED and the
 *         chain continues from its current dead-reckoned seed.
 *
 *      b) Behind-heading check — if the new position is more than
 *         BEHIND_ANGLE_DEG degrees behind the current heading (dot-product of
 *         heading vector vs delta vector < 0 beyond the threshold), the point
 *         is a GPS artefact or a stale repeated reading.  Also DISCARDED.
 *
 *    Only positions that pass both checks are used to "re-anchor" the chain.
 *
 * 3. VISUAL CONTINUITY ACROSS REBUILDS
 *    When a new snapshot arrives and _rebuildCheckpoints() fires, the OLD
 *    chain's position at nowMs is computed first and used as the seed for the
 *    new chain.  This means the aircraft never jumps — it continues from
 *    exactly where it was on screen, with the dead-reckoning direction updated
 *    to the freshly validated heading/speed from the new snapshot.
 *
 * 4. LOOKAHEAD ALWAYS > ONE POLL INTERVAL
 *    The chain extends LOOKAHEAD_MS (60 s) beyond the seed, guaranteeing that
 *    nowMs always falls within a valid [CP[k], CP[k+1]] pair between polls.
 */
@Injectable({ providedIn: 'root' })
export class AircraftInterpolationService {

  private readonly debug = inject(DebugPanelService);

  private readonly snapshots: TimedSnapshot[] = [];
  private static readonly MAX_SNAPSHOTS = 8;

  private readonly checkpointCache = new Map<string, Checkpoint[]>();
  private readonly trailBuffer     = new Map<string, TrailPoint[]>();

  static readonly TRAIL_WINDOW_MS      = 90_000;
  private static readonly TRAIL_MAX    = 300;
  static readonly CHECKPOINT_INTERVAL_MS = 4_000;

  /** Lookahead from seed — must exceed one full poll interval (~15 s). */
  private static readonly LOOKAHEAD_MS   = 60_000;

  /** Positions closer than this (metres) are treated as stationary. */
  private static readonly STATIONARY_M   = 50;

  /**
   * If the dot-product of (unit heading vector) · (unit delta-to-new-point
   * vector) is below this threshold the new point is considered "behind" and
   * is rejected.  cos(110°) ≈ −0.34 — rejects anything more than 110° off
   * the current heading.  This allows gentle turns but rejects GPS flips.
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

  // ─── Checkpoint rebuild ──────────────────────────────────────────────────────

  private _rebuildCheckpoints(): void {
    const prev = this.snapshots[this.snapshots.length - 2];
    const curr = this.snapshots[this.snapshots.length - 1];

    const nowMs    = Date.now();
    const STEP     = AircraftInterpolationService.CHECKPOINT_INTERVAL_MS;
    const LOOKAHEAD = AircraftInterpolationService.LOOKAHEAD_MS;
    const fwdSteps = Math.ceil(LOOKAHEAD / STEP);

    let rejectedCount = 0;

    curr.byId.forEach((currAc, id) => {
      const prevAc = prev.byId.get(id);

      // ── Determine the visual seed: the aircraft's current on-screen position ──
      //
      // If we already have a chain for this aircraft, evaluate it at nowMs.
      // This gives perfect visual continuity — the aircraft never jumps when
      // the chain is rebuilt.
      //
      // If no chain exists yet, seed from the previous snapshot's raw position.
      let seedLat:     number;
      let seedLon:     number;
      let seedHeading: number;
      let seedSpeed:   number;  // m/s for future dead-reckoning

      const existingChain = this.checkpointCache.get(id);
      if (existingChain && existingChain.length >= 2) {
        // Evaluate the existing chain at exactly nowMs
        const { lat, lon } = evalChainAt(existingChain, nowMs, STEP);
        seedLat     = lat;
        seedLon     = lon;
        // Use currAc heading/speed if they pass validation; otherwise keep
        // whatever the chain's current heading is (interpolated from last pair).
        seedHeading = currAc.trueTrack ?? (prevAc?.trueTrack ?? 0);
        seedSpeed   = currAc.velocity  ?? (prevAc?.velocity  ?? 0);
      } else if (prevAc && prevAc.latitude != null && prevAc.longitude != null) {
        seedLat     = prevAc.latitude!;
        seedLon     = prevAc.longitude!;
        seedHeading = prevAc.trueTrack ?? 0;
        seedSpeed   = prevAc.velocity  ?? 0;
      } else {
        // Brand new aircraft — seed directly from currAc
        seedLat     = currAc.latitude!;
        seedLon     = currAc.longitude!;
        seedHeading = currAc.trueTrack ?? 0;
        seedSpeed   = currAc.velocity  ?? 0;
      }

      // ── Validate the new ADS-B anchor (currAc position) ──────────────────
      //
      // We only use currAc to REDIRECT the dead-reckoning if:
      //   (a) it is meaningfully far from the seed        → not stationary
      //   (b) it is broadly in front of the heading       → not behind
      //
      // If it fails either check, we simply continue dead-reckoning from
      // the current seed with the current heading/speed (no correction).

      const distToNew = haversineM(seedLat, seedLon, currAc.latitude!, currAc.longitude!);
      let useNewAnchor = distToNew >= AircraftInterpolationService.STATIONARY_M;

      if (useNewAnchor) {
        // Dot-product check: bearing seed→currAc vs current heading
        const dot = bearingDot(seedLat, seedLon, currAc.latitude!, currAc.longitude!, seedHeading);
        if (dot < AircraftInterpolationService.BEHIND_DOT_THRESHOLD) {
          useNewAnchor = false;
          rejectedCount++;
          this.debug.info(
            `[Interp] REJECT behind-heading for ${id}: ` +
            `dist=${distToNew.toFixed(0)}m dot=${dot.toFixed(2)} hdg=${seedHeading.toFixed(0)}°`
          );
        }
      } else {
        // Stationary — no need to log every tick, just count
        rejectedCount++;
      }

      // ── Build the new chain ───────────────────────────────────────────────
      //
      // Seed CP[0] at nowMs (current visual position).
      // All subsequent CPs are dead-reckoned every STEP ms from the seed.
      //
      // If the new anchor is valid we BLEND toward it over the first few steps
      // so the heading correction is gradual rather than an instant snap.

      const cps: Checkpoint[] = [];

      // Use corrected heading/speed only if anchor is valid
      const drHeading = useNewAnchor ? (currAc.trueTrack ?? seedHeading) : seedHeading;
      const drSpeed   = useNewAnchor ? (currAc.velocity  ?? seedSpeed)   : seedSpeed;

      // If anchor valid and far away, we want to gently steer toward it.
      // Compute a blended heading that points from seed toward the new anchor,
      // weighted by how "on-track" the anchor is.
      let finalHeading = drHeading;
      if (useNewAnchor && distToNew > AircraftInterpolationService.STATIONARY_M) {
        const bearingToNew = bearingDeg(seedLat, seedLon, currAc.latitude!, currAc.longitude!);
        // Blend: 70% dead-reckoned heading, 30% bearing toward new anchor.
        // This corrects drift without snapping to a GPS-noisy new position.
        finalHeading = blendHeading(drHeading, bearingToNew, 0.30);
      }

      for (let i = 0; i <= fwdSteps; i++) {
        const elapsed = i * STEP;
        const dr      = i === 0
          ? { lat: seedLat, lon: seedLon }
          : deadReckon(seedLat, seedLon, finalHeading, drSpeed, elapsed);

        cps.push({ lat: dr.lat, lon: dr.lon, heading: finalHeading, timeMs: nowMs + elapsed });
      }

      this.checkpointCache.set(id, cps);
    });

    // Remove cache entries for aircraft absent from current snapshot
    this.checkpointCache.forEach((_, id) => {
      if (!curr.byId.has(id)) this.checkpointCache.delete(id);
    });

    this.debug.info(
      `[Interp] rebuild: ${curr.byId.size} aircraft, ` +
      `fwd=${fwdSteps}×4s, rejected=${rejectedCount}`
    );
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

      if (cps.length < 2) {
        const cp = cps[0];
        result.push({
          icao24: id, lat: cp.lat, lon: cp.lon, heading: cp.heading,
          baroAltitude: ac.baroAltitude, velocity: ac.velocity,
          verticalRate: ac.verticalRate ?? null,
          callsign: ac.callsign, originCountry: ac.originCountry,
          onGround: ac.onGround, isNew: true,
          targetLat: cp.lat, targetLon: cp.lon, alpha: 1,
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
      let   alpha = Math.max(0, Math.min(1, (nowMs - cp0.timeMs) / STEP));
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

  getFuturePositions(states: InterpolatedAircraft[], aheadMs: number): FuturePosition[] {
    return states
      .filter(a => !a.onGround && (a.velocity ?? 0) > 10)
      .map(a => {
        const dr = deadReckon(a.lat, a.lon, a.heading, a.velocity ?? 0, aheadMs);
        return { icao24: a.icao24, callsign: a.callsign, lat: dr.lat, lon: dr.lon, heading: a.heading, aheadMs };
      });
  }

  reset(): void {
    this.snapshots.length = 0;
    this.checkpointCache.clear();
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

/**
 * Blend two headings, weighting toward h1 by factor t ∈ [0,1].
 * Uses shortest-arc so 350° + 30° blends correctly.
 */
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

/** Haversine distance in metres between two lat/lon points. */
function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R  = 6_371_000;
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δφ = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ = ((lon2 - lon1) * Math.PI) / 180;
  const a  = Math.sin(Δφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Compute the bearing (degrees, 0=N, CW) from (lat1,lon1) to (lat2,lon2).
 * Used to compare the direction to a new ADS-B point against current heading.
 */
function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const φ1  = (lat1 * Math.PI) / 180;
  const φ2  = (lat2 * Math.PI) / 180;
  const Δλ  = ((lon2 - lon1) * Math.PI) / 180;
  const y   = Math.sin(Δλ) * Math.cos(φ2);
  const x   = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/**
 * Dot-product between the unit heading vector and the unit vector
 * pointing from (lat1,lon1) toward (lat2,lon2).
 *
 * Result ∈ [−1, 1]:
 *   +1  → new point is exactly ahead
 *    0  → new point is 90° to the side
 *   −1  → new point is directly behind
 */
function bearingDot(
  lat1: number, lon1: number,
  lat2: number, lon2: number,
  headingDeg: number
): number {
  const bearing = bearingDeg(lat1, lon1, lat2, lon2);
  const delta   = ((bearing - headingDeg + 540) % 360) - 180;   // in (−180, 180]
  return Math.cos((delta * Math.PI) / 180);
}

/**
 * Evaluate a checkpoint chain at an arbitrary `nowMs` and return
 * the interpolated (lat, lon).  Used to find the visual seed position
 * before rebuilding the chain.
 */
function evalChainAt(
  cps:   Checkpoint[],
  nowMs: number,
  step:  number
): { lat: number; lon: number } {
  if (cps.length === 0) return { lat: 0, lon: 0 };
  if (cps.length === 1) return { lat: cps[0].lat, lon: cps[0].lon };

  let k = cps.length - 2;
  for (let i = 0; i < cps.length - 1; i++) {
    if (nowMs >= cps[i].timeMs && nowMs < cps[i + 1].timeMs) { k = i; break; }
  }
  k = Math.max(0, Math.min(k, cps.length - 2));

  const cp0   = cps[k];
  const cp1   = cps[k + 1];
  const alpha = Math.max(0, Math.min(1, (nowMs - cp0.timeMs) / step));
  return { lat: lerp(cp0.lat, cp1.lat, alpha), lon: lerp(cp0.lon, cp1.lon, alpha) };
}

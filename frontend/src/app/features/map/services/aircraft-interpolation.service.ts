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
   * The exact position from the latest received snapshot — i.e. the "next target"
   * the interpolation is moving toward.  Used in debug mode to draw the target
   * dot and dashed line.  Equals (lat, lon) when the aircraft is new or stale.
   */
  targetLat:     number;
  targetLon:     number;
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * AircraftInterpolationService
 *
 * Maintains a two-snapshot window (previousSnapshot, currentSnapshot) and
 * computes smoothly interpolated aircraft positions on every animation frame.
 *
 * Algorithm
 * ---------
 *   alpha = clamp((nowMs - t0) / (t1 - t0),  0, 1)
 *
 *   For each aircraft present in BOTH snapshots:
 *     lat = lat0 + alpha * (lat1 - lat0)
 *     lon = lon0 + alpha * (lon1 - lon0)
 *     heading = shortest-arc lerp on [0, 360)
 *
 *   Aircraft only in currentSnapshot → rendered at their exact position (isNew).
 *   Aircraft only in previousSnapshot → held at their last known position until
 *     the next snapshot confirms they are gone (stale grace period: 30 s).
 */
@Injectable({ providedIn: 'root' })
export class AircraftInterpolationService {

  private readonly debug = inject(DebugPanelService);

  private previous: TimedSnapshot | null = null;
  private current:  TimedSnapshot | null = null;

  /**
   * Per-aircraft position history used to draw flight trails.
   * Key = icao24.  Each array is kept in chronological order (oldest first).
   * Points older than TRAIL_WINDOW_MS are pruned on every push.
   */
  private readonly trailBuffer = new Map<string, TrailPoint[]>();

  /** How far back the trail extends (80 seconds). */
  private static readonly TRAIL_WINDOW_MS = 80_000;

  /** Maximum number of trail points stored per aircraft (caps memory use). */
  private static readonly TRAIL_MAX_POINTS = 200;

  /**
   * When true  → interpolate previous→current (delayed mode).
   * When false → dead-reckon forward from current (live mode).
   */
  private _delayedMode = false;

  /** Grace period before a missing aircraft is removed from the map (ms). */
  private static readonly STALE_GRACE_MS = 30_000;

  /** Throttle debug ticks – log every Nth frame only. */
  private _tickCount = 0;
  private static readonly DEBUG_TICK_EVERY = 10;

  // ─── Public API ─────────────────────────────────────────────────────────────

  get isDelayedMode(): boolean { return this._delayedMode; }

  /** Call this whenever the traffic mode changes. */
  setDelayedMode(delayed: boolean): void {
    this._delayedMode = delayed;
  }

  /**
   * Feed a new snapshot into the service.
   * Call this every time the polling loop receives a backend response.
   */
  pushSnapshot(timestampMs: number, aircraft: AircraftState[]): void {
    // Ignore snapshots older than the current one (e.g. out-of-order responses).
    if (this.current && timestampMs <= this.current.timestampMs) return;

    this.previous = this.current;
    this.current  = {
      timestampMs,
      receivedAtMs: Date.now(),
      byId: new Map(
        aircraft
          .filter(a => a.latitude != null && a.longitude != null)
          .map(a => [a.icao24, a])
      ),
    };
    // Trail recording is done externally via recordTrailPoint(),
    // called from the animation loop with the actual VISUAL (interpolated) position.
  }

  /**
   * Record one visual position into the trail ring-buffer for an aircraft.
   * Must be called from the animation loop with the interpolated lat/lon —
   * NOT from pushSnapshot() — so the trail always shows the PAST visual path,
   * never a future/ahead snapshot position.
   */
  recordTrailPoint(icao24: string, lat: number, lon: number, nowMs: number): void {
    const cutoff = nowMs - AircraftInterpolationService.TRAIL_WINDOW_MS;
    const maxPts = AircraftInterpolationService.TRAIL_MAX_POINTS;

    let pts = this.trailBuffer.get(icao24);
    if (!pts) { pts = []; this.trailBuffer.set(icao24, pts); }

    pts.push({ lat, lon, recordedAtMs: nowMs });

    // Prune entries older than TRAIL_WINDOW_MS
    let start = 0;
    while (start < pts.length && pts[start].recordedAtMs < cutoff) start++;
    if (start > 0) pts.splice(0, start);

    // Hard cap
    if (pts.length > maxPts) pts.splice(0, pts.length - maxPts);
  }

  /**
   * Returns interpolated/dead-reckoned positions for all known aircraft at `nowMs`.
   *
   * Live mode (default):
   *   Dead-reckon every aircraft forward from its current snapshot position
   *   using its own speed + heading.  No previous snapshot needed.
   *   targetLat/targetLon = current position (not used for debug overlay).
   *
   * Delayed mode:
   *   Interpolate linearly from previous → current snapshot (alpha 0→1).
   *   Beyond current (alpha > 1) → dead-reckon from current.
   *   targetLat/targetLon = current snapshot position (the real waypoint).
   */
  getInterpolatedStates(nowMs: number): InterpolatedAircraft[] {
    if (!this.current) return [];

    const result: InterpolatedAircraft[] = [];
    const handled = new Set<string>();

    if (this._delayedMode) {
      // ── DELAYED MODE: interpolate previous → current ────────────────────
      //
      // Alpha computation:
      //   Snapshot timestamps (capturedAtUtc) are ~30s in the past — using
      //   them directly against Date.now() would give alpha >> 1 always.
      //
      //   Instead we anchor alpha to the CLIENT reception clock:
      //     alpha = elapsed since current was received / expected poll window
      //
      //   This gives alpha ∈ [0, 1] over the 15s between polls, then > 1
      //   until the next snapshot arrives (at which point previous/current shift).
      //
      //   Effect: aircraft glides from previous position → current position
      //   over exactly 15s, then stays at current (clamped) until next poll.
      //   The target dot is ALWAYS ahead (at current) while alpha < 1.

      const POLL_WINDOW_MS = 15_000;
      let alpha = 1;

      if (this.previous && this.current.receivedAtMs > 0) {
        const elapsed = nowMs - this.current.receivedAtMs;
        alpha = elapsed / POLL_WINDOW_MS;
        alpha = Math.max(0, alpha);   // clamp lower bound only
      }

      // Clamp to [0, 1] for display — beyond 1 means "waiting for next snapshot",
      // hold at current position (no dead-reckoning past the known target).
      const alphaDisplay = Math.min(1, alpha);

      this.current.byId.forEach((curr, id) => {
        handled.add(id);
        const prev = this.previous?.byId.get(id);

        if (prev && prev.latitude != null && prev.longitude != null
                 && curr.latitude != null && curr.longitude != null) {
          // Interpolate from previous → current using clamped alpha.
          // When alpha >= 1 aircraft sits exactly at current (target reached).
          result.push({
            icao24:        id,
            lat:           lerp(prev.latitude,  curr.latitude!,  alphaDisplay),
            lon:           lerp(prev.longitude, curr.longitude!, alphaDisplay),
            heading:       lerpHeading(prev.trueTrack ?? 0, curr.trueTrack ?? 0, alphaDisplay),
            baroAltitude:  curr.baroAltitude,
            velocity:      curr.velocity,
            callsign:      curr.callsign,
            originCountry: curr.originCountry,
            onGround:      curr.onGround,
            isNew:         false,
            targetLat:     curr.latitude!,   // always the current snapshot = target ahead
            targetLon:     curr.longitude!,
          });
        } else {
          // New aircraft — no previous position, snap directly to current
          result.push({
            icao24:        id,
            lat:           curr.latitude!,
            lon:           curr.longitude!,
            heading:       curr.trueTrack ?? 0,
            baroAltitude:  curr.baroAltitude,
            velocity:      curr.velocity,
            callsign:      curr.callsign,
            originCountry: curr.originCountry,
            onGround:      curr.onGround,
            isNew:         true,
            targetLat:     curr.latitude!,
            targetLon:     curr.longitude!,
          });
        }
      });

      // Stale grace period (aircraft that left the current snapshot)
      if (this.previous) {
        const staleCutoff = nowMs - AircraftInterpolationService.STALE_GRACE_MS;
        this.previous.byId.forEach((prev, id) => {
          if (handled.has(id)) return;
          if (this.previous!.timestampMs < staleCutoff) return;
          if (prev.latitude == null || prev.longitude == null) return;
          result.push({
            icao24:        id,
            lat:           prev.latitude,
            lon:           prev.longitude,
            heading:       prev.trueTrack ?? 0,
            baroAltitude:  prev.baroAltitude,
            velocity:      prev.velocity,
            callsign:      prev.callsign,
            originCountry: prev.originCountry,
            onGround:      prev.onGround,
            isNew:         false,
            targetLat:     prev.latitude,
            targetLon:     prev.longitude,
          });
        });
      }

    } else {
      // ── LIVE MODE: dead-reckon forward from current snapshot ────────────
      // We never interpolate toward a past position — we project forward.
      const extraMs = Math.max(0, nowMs - this.current.timestampMs);

      this.current.byId.forEach((curr, id) => {
        if (curr.latitude == null || curr.longitude == null) return;
        handled.add(id);

        const dr = deadReckon(curr.latitude!, curr.longitude!,
                              curr.trueTrack ?? 0, curr.velocity ?? 0, extraMs);
        result.push({
          icao24:        id,
          lat:           dr.lat,
          lon:           dr.lon,
          heading:       curr.trueTrack ?? 0,
          baroAltitude:  curr.baroAltitude,
          velocity:      curr.velocity,
          callsign:      curr.callsign,
          originCountry: curr.originCountry,
          onGround:      curr.onGround,
          isNew:         false,
          // In live mode targetLat/Lon = current position (not used by overlay)
          targetLat:     curr.latitude!,
          targetLon:     curr.longitude!,
        });
      });

      // Stale grace: hold aircraft that disappeared from latest snapshot
      if (this.previous) {
        const staleCutoff = nowMs - AircraftInterpolationService.STALE_GRACE_MS;
        this.previous.byId.forEach((prev, id) => {
          if (handled.has(id)) return;
          if (this.previous!.timestampMs < staleCutoff) return;
          if (prev.latitude == null || prev.longitude == null) return;
          result.push({
            icao24:        id,
            lat:           prev.latitude,
            lon:           prev.longitude,
            heading:       prev.trueTrack ?? 0,
            baroAltitude:  prev.baroAltitude,
            velocity:      prev.velocity,
            callsign:      prev.callsign,
            originCountry: prev.originCountry,
            onGround:      prev.onGround,
            isNew:         false,
            targetLat:     prev.latitude,
            targetLon:     prev.longitude,
          });
        });
      }
    }

    // ── Debug tick (throttled) ─────────────────────────────────────────────
    if (++this._tickCount % AircraftInterpolationService.DEBUG_TICK_EVERY === 0) {
      const mode = this._delayedMode ? 'delayed' : 'live';
      const t0Age = this.previous
        ? ((nowMs - this.previous.timestampMs) / 1000).toFixed(1) : 'n/a';
      const t1Age = this.current
        ? ((nowMs - this.current.timestampMs)  / 1000).toFixed(1) : 'n/a';
      const alphaStr = this._delayedMode
        ? `α=${Math.min(1, Math.max(0,
            (nowMs - (this.current?.receivedAtMs ?? nowMs)) / 15000
          )).toFixed(3)}`
        : 'fwd';
      this.debug.tick(
        `[Interp/${mode}] ${alphaStr} t0-age=${t0Age}s t1-age=${t1Age}s` +
        ` curr=${this.current?.byId.size ?? 0}` +
        ` prev=${this.previous?.byId.size ?? 0}` +
        ` out=${result.length}`
      );
    }

    return result;
  }

  /** Clear all state (e.g. when traffic is disabled). */
  reset(): void {
    this.previous = null;
    this.current  = null;
    this._tickCount = 0;
    this.trailBuffer.clear();
    this.debug.info('[Interpolation] reset');
  }

  /**
   * Returns the ordered trail positions for one aircraft over the last
   * `windowMs` milliseconds (oldest → newest), ready for Leaflet Polyline.
   *
   * The current interpolated position is passed in and always appended as the
   * final point so the visible trail tip connects exactly to the marker,
   * even between recording ticks.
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

    // Always append the live interpolated tip — the last stored point may be
    // up to ANIMATION_INTERVAL_MS (~100 ms) old, which would leave a tiny gap.
    filtered.push({ lat: currentLat, lon: currentLon, recordedAtMs: nowMs });

    return filtered;
  }

  /**
   * Returns the raw positions from the CURRENT snapshot keyed by icao24.
   * These are the real "next waypoint" coordinates the interpolation is
   * converging toward.  Used by the debug overlay to draw target dots.
   */
  getCurrentSnapshotPositions(): Map<string, { lat: number; lon: number }> {
    const result = new Map<string, { lat: number; lon: number }>();
    if (!this.current) return result;
    this.current.byId.forEach((a, id) => {
      if (a.latitude != null && a.longitude != null) {
        result.set(id, { lat: a.latitude!, lon: a.longitude! });
      }
    });
    return result;
  }

  /**
   * Returns the raw positions from the PREVIOUS snapshot keyed by icao24.
   * Used by the debug overlay to show where the aircraft came FROM.
   */
  getPreviousSnapshotPositions(): Map<string, { lat: number; lon: number }> {
    const result = new Map<string, { lat: number; lon: number }>();
    if (!this.previous) return result;
    this.previous.byId.forEach((a, id) => {
      if (a.latitude != null && a.longitude != null) {
        result.set(id, { lat: a.latitude!, lon: a.longitude! });
      }
    });
    return result;
  }
}

// ── Pure math helpers ──────────────────────────────────────────────────────────

/** Linear interpolation. */
function lerp(a: number, b: number, t: number): number {
  return a + t * (b - a);
}

/**
 * Shortest-arc heading interpolation on [0, 360).
 * Handles the 350° → 10° wraparound correctly.
 */
function lerpHeading(h0: number, h1: number, t: number): number {
  let delta = ((h1 - h0 + 540) % 360) - 180;   // delta in (-180, 180]
  return (h0 + t * delta + 360) % 360;
}

/**
 * Dead-reckoning: project a position forward by `elapsedMs` milliseconds
 * given a true track (degrees) and speed (m/s).
 *
 * Uses the flat-Earth approximation which is accurate to < 0.1% over 100 km.
 *   Δlat = (speed * cos(track) * elapsedS) / EARTH_RADIUS_M   (radians → degrees)
 *   Δlon = (speed * sin(track) * elapsedS) / (EARTH_RADIUS_M * cos(lat))
 */
function deadReckon(
  lat: number, lon: number,
  headingDeg: number, speedMs: number,
  elapsedMs: number
): { lat: number; lon: number } {
  if (speedMs <= 0 || elapsedMs <= 0) return { lat, lon };

  const EARTH_R = 6_371_000;                          // metres
  const elapsedS = elapsedMs / 1000;
  const trackRad = (headingDeg * Math.PI) / 180;
  const latRad   = (lat        * Math.PI) / 180;

  const dLat = (speedMs * Math.cos(trackRad) * elapsedS) / EARTH_R;
  const dLon = (speedMs * Math.sin(trackRad) * elapsedS) / (EARTH_R * Math.cos(latRad));

  return {
    lat: lat + (dLat * 180) / Math.PI,
    lon: lon + (dLon * 180) / Math.PI,
  };
}


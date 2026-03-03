/**
 * smooth-track-sampler.ts
 * ════════════════════════════════════════════════════════════════════════════
 * Pure helper functions for sampling a wall-clock-aligned TrackSeries.
 *
 * SINGLE SOURCE OF TRUTH
 * ─────────────────────
 * Both the animation loop (getBestVisibleStates) and the debug overlay
 * (applyDebugOverlay) MUST use these functions so:
 *   • the marker position,
 *   • the cyan "next-point" debug dot, and
 *   • the orange "+15 s ahead" debug dot
 * are all derived from the same smoothed TrackSeries object.
 *
 * No raw ADS-B coordinates or dead-reckoning fallbacks are used here.
 * Callers that need a fallback for DR-only aircraft (no TrackSeries)
 * must handle the `null` return value themselves.
 */

import { TrackSeries } from './aircraft-interpolation.service';

/** A position + heading result from the smoothed track. */
export interface SmoothedSample {
  lat:     number;
  lon:     number;
  heading: number;
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/** Linear interpolation. */
function lerp(a: number, b: number, t: number): number {
  return a + t * (b - a);
}

/** Bearing in degrees from point A to point B. */
function bearingDeg(
  lat1: number, lon1: number,
  lat2: number, lon2: number,
): number {
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const y  = Math.sin(dl) * Math.cos(p2);
  const x  = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Haversine distance in metres. */
function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R   = 6_371_000;
  const p1  = (lat1 * Math.PI) / 180;
  const p2  = (lat2 * Math.PI) / 180;
  const dlat = ((lat2 - lat1) * Math.PI) / 180;
  const dlon = ((lon2 - lon1) * Math.PI) / 180;
  const a   = Math.sin(dlat / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dlon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Binary-search interpolation of a wall-clock-aligned points array.
 * Returns `null` when `wallMs` is strictly outside the array's time range.
 */
function interpolatePoints(
  pts:    Array<{ wallMs: number; lat: number; lon: number }>,
  wallMs: number,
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

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Interpolates the smoothed `series` at `wallMs` and derives heading from
 * the central-difference tangent (prev → next, each 4 s apart).
 *
 * Returns `null` when:
 *   • `series` is null (DR-only aircraft, no backend track cached), or
 *   • `wallMs` is outside the series' time range.
 *
 * Callers should fall back to the checkpoint chain or dead-reckoning when
 * this returns `null`.
 *
 * @param series  The wall-clock-aligned TrackSeries from
 *                `AircraftInterpolationService.getBestTrackForDebug()`.
 * @param wallMs  Target wall-clock millisecond (e.g. `monoNow()` or `monoNow() + 15_000`).
 * @param stepMs  Step used for central-difference heading derivation (default 4 000 ms).
 */
export function sampleSmoothedTrackAt(
  series: TrackSeries | null,
  wallMs: number,
  stepMs = 4_000,
): SmoothedSample | null {
  if (!series || !series.points.length) return null;

  const pos = interpolatePoints(series.points, wallMs);
  if (!pos) return null;

  // Central-difference tangent for heading
  const prevPos = interpolatePoints(series.points, wallMs - stepMs);
  const nextPos = interpolatePoints(series.points, wallMs + stepMs);

  let heading: number;
  if (prevPos && nextPos) {
    const d = haversineM(prevPos.lat, prevPos.lon, nextPos.lat, nextPos.lon);
    heading  = d > 1 ? bearingDeg(prevPos.lat, prevPos.lon, nextPos.lat, nextPos.lon) : 0;
  } else if (nextPos) {
    const d = haversineM(pos.lat, pos.lon, nextPos.lat, nextPos.lon);
    heading  = d > 1 ? bearingDeg(pos.lat, pos.lon, nextPos.lat, nextPos.lon) : 0;
  } else if (prevPos) {
    const d = haversineM(prevPos.lat, prevPos.lon, pos.lat, pos.lon);
    heading  = d > 1 ? bearingDeg(prevPos.lat, prevPos.lon, pos.lat, pos.lon) : 0;
  } else {
    heading = 0;
  }

  return { lat: pos.lat, lon: pos.lon, heading };
}

/**
 * Returns the FIRST point in `series` whose `wallMs` is strictly greater
 * than `afterWallMs` — i.e. the "next" point after the current animation
 * moment.  This is the canonical cyan "next snapshot target" pointer.
 *
 * Returns `null` when:
 *   • `series` is null, or
 *   • there is no point after `afterWallMs` in the series.
 *
 * @param series       The wall-clock-aligned TrackSeries.
 * @param afterWallMs  The current wall-clock ms (the "now" boundary).
 */
export function nextPointInSeries(
  series:      TrackSeries | null,
  afterWallMs: number,
): SmoothedSample | null {
  if (!series || !series.points.length) return null;

  // Find the first point strictly after afterWallMs
  for (const pt of series.points) {
    if (pt.wallMs > afterWallMs) {
      // Derive heading: forward-looking from the previous point (or self)
      const idx = series.points.indexOf(pt);
      const prev = idx > 0 ? series.points[idx - 1] : null;
      const next = idx < series.points.length - 1 ? series.points[idx + 1] : null;

      let heading: number;
      if (prev && next) {
        const d = haversineM(prev.lat, prev.lon, next.lat, next.lon);
        heading  = d > 1 ? bearingDeg(prev.lat, prev.lon, next.lat, next.lon) : 0;
      } else if (next) {
        const d = haversineM(pt.lat, pt.lon, next.lat, next.lon);
        heading  = d > 1 ? bearingDeg(pt.lat, pt.lon, next.lat, next.lon) : 0;
      } else if (prev) {
        const d = haversineM(prev.lat, prev.lon, pt.lat, pt.lon);
        heading  = d > 1 ? bearingDeg(prev.lat, prev.lon, pt.lat, pt.lon) : 0;
      } else {
        heading = 0;
      }

      return { lat: pt.lat, lon: pt.lon, heading };
    }
  }

  return null; // afterWallMs is at or beyond the end of the series
}




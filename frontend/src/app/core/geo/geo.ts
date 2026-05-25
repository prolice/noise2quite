/**
 * geo.ts
 * ════════════════════════════════════════════════════════════════════════════
 * Single source of truth for geographic helpers used across the frontend.
 *
 * Replaces the five inlined Haversine copies that previously lived in
 * `flight-position-cache.service.ts`, `aircraft-interpolation.service.ts`,
 * `smooth-track-sampler.ts` and `track-sync.service.ts`. Each duplicate had
 * its own slightly different constant and rounding behaviour.
 */

/** Mean Earth radius (metres) — IUGG value. */
export const EARTH_RADIUS_M = 6_371_000;

/** Mean Earth radius (kilometres). */
export const EARTH_RADIUS_KM = 6_371;

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/** Great-circle distance in metres between two WGS-84 points (Haversine). */
export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const φ1 = lat1 * DEG2RAD;
  const φ2 = lat2 * DEG2RAD;
  const dφ = (lat2 - lat1) * DEG2RAD;
  const dλ = (lon2 - lon1) * DEG2RAD;
  const a  = Math.sin(dφ / 2) ** 2
           + Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ / 2) ** 2;
  return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Great-circle distance in kilometres between two WGS-84 points. */
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  return haversineM(lat1, lon1, lat2, lon2) / 1000;
}

/**
 * Initial bearing (compass degrees, 0–360) from (lat1,lon1) to (lat2,lon2).
 * 0° = north, 90° = east, 180° = south, 270° = west.
 */
export function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const φ1 = lat1 * DEG2RAD;
  const φ2 = lat2 * DEG2RAD;
  const Δλ = (lon2 - lon1) * DEG2RAD;
  const y  = Math.sin(Δλ) * Math.cos(φ2);
  const x  = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return ((Math.atan2(y, x) * RAD2DEG) + 360) % 360;
}

/**
 * Linear interpolation. Convenience helper bundled here because every animation
 * site needs both haversine and lerp.
 */
export function lerp(a: number, b: number, t: number): number {
  return a + t * (b - a);
}

/**
 * Angle-aware lerp: takes the shortest path around the 0°/360° wrap.
 * Returns the closest equivalent angle in [0, 360).
 */
export function lerpAngle(h0: number, h1: number, t: number): number {
  const delta = ((h1 - h0 + 540) % 360) - 180;
  return (h0 + t * delta + 360) % 360;
}

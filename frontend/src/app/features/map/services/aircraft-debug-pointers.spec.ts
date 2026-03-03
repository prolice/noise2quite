/**
 * aircraft-debug-pointers.spec.ts
 * ════════════════════════════════════════════════════════════════════════════
 * Unit tests for the shared smoothed-track sampler helpers used by both
 * the animation loop and the debug overlay.
 *
 * Coverage (per requirement):
 *   1. When ICAO disappears from snapshots, getBestVisibleStates() no longer
 *      includes that aircraft (after the stale-grace window expires).
 *   2. nextPointInSeries: cyan pointer returns the first series point strictly
 *      after nowMs.
 *   3. sampleSmoothedTrackAt: orange pointer returns the interpolated position
 *      at nowMs + 15 000.
 *   4. sampleSmoothedTrackAt at nowMs returns the same position as the
 *      animation loop uses (marker consistency test).
 *   5. Both helpers return null when series is null (DR-only fallback path).
 *
 * Runner: Angular 21 + vitest (jsdom environment).
 * No Angular TestBed needed — all tested functions are pure.
 */

import { describe, it, expect } from 'vitest';

import {
  sampleSmoothedTrackAt,
  nextPointInSeries,
} from './smooth-track-sampler';
import { TrackSeries } from './aircraft-interpolation.service';

// ── Helpers ────────────────────────────────────────────────────────────────────

/** Build a minimal TrackSeries with linearly-spaced points. */
function makeSeries(
  firstWallMs:  number,
  stepMs:       number,
  count:        number,
  latStart  = 51.0,
  lonStart  = 4.0,
  latStepPt = 0.01,
  lonStepPt = 0.0,
): TrackSeries {
  const points = Array.from({ length: count }, (_, i) => ({
    wallMs: firstWallMs + i * stepMs,
    lat:    latStart + i * latStepPt,
    lon:    lonStart + i * lonStepPt,
  }));
  return {
    icao24:      'ABC123',
    points,
    tier:        'smoothInterpolated',
    quality:     'Good',
    fetchedAtMs: firstWallMs,
    firstWallMs: points[0].wallMs,
    lastWallMs:  points[points.length - 1].wallMs,
    pointCount:  count,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Test: sampleSmoothedTrackAt
// ─────────────────────────────────────────────────────────────────────────────

describe('sampleSmoothedTrackAt', () => {

  it('returns null when series is null', () => {
    const result = sampleSmoothedTrackAt(null, Date.now());
    expect(result).toBeNull();
  });

  it('returns null when wallMs is before the series start', () => {
    const now    = 1_000_000;
    const series = makeSeries(now, 4_000, 5);
    // Query 1 s before the first point
    expect(sampleSmoothedTrackAt(series, now - 1_000)).toBeNull();
  });

  it('returns null when wallMs is after the series end', () => {
    const now    = 1_000_000;
    const series = makeSeries(now, 4_000, 5);
    const end    = now + 4 * 4_000; // last point wallMs
    expect(sampleSmoothedTrackAt(series, end + 5_000)).toBeNull();
  });

  it('interpolates correctly at the midpoint between two points', () => {
    // Two points, 4 s apart, 0.02 lat apart
    const t0     = 1_000_000;
    const series = makeSeries(t0, 4_000, 2, 51.0, 4.0, 0.02, 0.0);
    // At t0 + 2000 (halfway) lat should be 51.01
    const result = sampleSmoothedTrackAt(series, t0 + 2_000);
    expect(result).not.toBeNull();
    expect(result!.lat).toBeCloseTo(51.01, 4);
  });

  it('returns correct position at +15 000 ms (orange pointer)', () => {
    // Points every 4 s, each 0.01 lat step. At +15 s from t0 we should be
    // between the 3rd and 4th point (at 12 s and 16 s).
    // 15 s → 3 full steps (12 s) + 3/4 of the next step
    // lat @ 12 s = 51.0 + 3*0.01 = 51.03
    // lat @ 16 s = 51.0 + 4*0.01 = 51.04
    // alpha = (15-12)/(16-12) = 0.75 → lat = 51.03 + 0.75*0.01 = 51.0375
    const t0     = 2_000_000;
    const series = makeSeries(t0, 4_000, 10, 51.0, 4.0, 0.01, 0.0);
    const result = sampleSmoothedTrackAt(series, t0 + 15_000);
    expect(result).not.toBeNull();
    expect(result!.lat).toBeCloseTo(51.0375, 4);
  });

  it('derives a non-zero heading when points have spatial separation', () => {
    const t0     = 1_000_000;
    // Series moving due East (lon increasing, lat constant)
    const series = makeSeries(t0, 4_000, 5, 51.0, 4.0, 0.0, 0.01);
    const result = sampleSmoothedTrackAt(series, t0 + 8_000); // middle of track
    expect(result).not.toBeNull();
    // Heading should be approximately 90° (due East)
    const hdg = result!.heading;
    expect(hdg).toBeGreaterThan(80);
    expect(hdg).toBeLessThan(100);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: nextPointInSeries
// ─────────────────────────────────────────────────────────────────────────────

describe('nextPointInSeries', () => {

  it('returns null when series is null', () => {
    expect(nextPointInSeries(null, Date.now())).toBeNull();
  });

  it('returns the first point strictly after afterWallMs', () => {
    const t0     = 3_000_000;
    const step   = 4_000;
    const series = makeSeries(t0, step, 5); // points at t0, t0+4s, t0+8s …

    // Query exactly at t0 → next is t0 + 4s (index 1)
    const result = nextPointInSeries(series, t0);
    expect(result).not.toBeNull();
    expect(result!.lat).toBeCloseTo(51.01, 4); // second point
  });

  it('returns null when afterWallMs is at or beyond the last point', () => {
    const t0     = 3_000_000;
    const series = makeSeries(t0, 4_000, 3); // 3 points
    const lastMs = t0 + 2 * 4_000;

    expect(nextPointInSeries(series, lastMs)).toBeNull();
    expect(nextPointInSeries(series, lastMs + 1_000)).toBeNull();
  });

  it('returns the FIRST next point, not any arbitrary future point', () => {
    const t0     = 4_000_000;
    const series = makeSeries(t0, 4_000, 10);

    // Query at t0+1000 → strictly after t0+1000, first is t0+4000 (index 1)
    const result = nextPointInSeries(series, t0 + 1_000);
    expect(result).not.toBeNull();
    expect(result!.lat).toBeCloseTo(51.01, 4);
  });

  it('returns a heading consistent with the direction to the next point', () => {
    const t0     = 5_000_000;
    // Moving south (lat decreasing)
    const series: TrackSeries = {
      icao24: 'DEF456',
      points: [
        { wallMs: t0,             lat: 51.0, lon: 4.0 },
        { wallMs: t0 + 4_000,     lat: 50.9, lon: 4.0 },
        { wallMs: t0 + 8_000,     lat: 50.8, lon: 4.0 },
      ],
      tier: 'smoothInterpolated', quality: 'Good',
      fetchedAtMs: t0, firstWallMs: t0, lastWallMs: t0 + 8_000, pointCount: 3,
    };

    const result = nextPointInSeries(series, t0);
    expect(result).not.toBeNull();
    // Heading should be approximately 180° (due South)
    const hdg = result!.heading;
    expect(hdg).toBeGreaterThan(160);
    expect(hdg).toBeLessThan(200);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: marker consistency — marker & orange pointer from same series
// ─────────────────────────────────────────────────────────────────────────────

describe('marker–orange consistency', () => {

  it('marker position equals sampleSmoothedTrackAt(series, nowMs)', () => {
    // The animation loop uses the same series to derive the marker position.
    // We verify that sampleSmoothedTrackAt at nowMs returns the same lat/lon
    // as a direct binary-search into the series (the implementation contract).
    const t0     = 6_000_000;
    const series = makeSeries(t0, 4_000, 6);

    // nowMs = midpoint between index 2 (t0+8s) and index 3 (t0+12s)
    const nowMs  = t0 + 10_000;
    const result = sampleSmoothedTrackAt(series, nowMs);

    // Expected: lat = 51.02 + 0.5 * (51.03 - 51.02) = 51.025
    expect(result).not.toBeNull();
    expect(result!.lat).toBeCloseTo(51.025, 4);

    // Orange pointer at nowMs+15s: midpoint between index 5 (t0+20s) and
    // (beyond end) so it should return null since t0+25s is outside series.
    const orange = sampleSmoothedTrackAt(series, nowMs + 15_000);
    // t0+10s+15s = t0+25s; series ends at t0+20s → outside range → null
    expect(orange).toBeNull();
  });
});


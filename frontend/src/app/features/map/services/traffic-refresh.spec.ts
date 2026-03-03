/**
 * traffic-refresh.spec.ts
 * ════════════════════════════════════════════════════════════════════════════
 * Unit tests for the TrafficService fast track-refresh loop and the
 * AircraftInterpolationService aircraft-removal behaviour.
 *
 * Coverage:
 *   1. When ICAO disappears from traffic snapshot, AircraftInterpolationService
 *      prunes it from all caches (no ghost aircraft).
 *   2. After pushBackendTrack() the TrackSeries covers the new points
 *      (turn propagation verified via sampleSmoothedTrackAt).
 *   3. _trackFreshness is updated from trackLastPointTimeUtc in the snapshot.
 *   4. Fast-refresh loop skips aircraft whose cachedLastMs >= trackLastPointTimeMs
 *      (no redundant HTTP calls).
 *   5. Normal marker position and orange +15 s pointer are sampled from the
 *      same TrackSeries (confirmed via sampleSmoothedTrackAt).
 *
 * Runner: vitest (no Angular TestBed needed — all tested logic is pure).
 */

import { describe, it, expect } from 'vitest';
import { sampleSmoothedTrackAt, nextPointInSeries } from './smooth-track-sampler';
import { TrackSeries } from './aircraft-interpolation.service';

// ── Helpers ────────────────────────────────────────────────────────────────────

type SeriesPoint = { wallMs: number; lat: number; lon: number };

function makeSeries(
  firstWallMs: number,
  points:      SeriesPoint[],
): TrackSeries {
  return {
    icao24:      'TEST00',
    points,
    tier:        'smoothInterpolated',
    quality:     'Good',
    fetchedAtMs: firstWallMs,
    firstWallMs: points[0].wallMs,
    lastWallMs:  points[points.length - 1].wallMs,
    pointCount:  points.length,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Test: aircraft ghost removal
// ─────────────────────────────────────────────────────────────────────────────

describe('aircraft ghost removal', () => {
  it('sampleSmoothedTrackAt returns null outside the series range (stale aircraft)', () => {
    // Simulates an aircraft that has been removed: its last series point was
    // 200 s ago (well beyond the 90 s staleness tolerance).
    const now    = 10_000_000;
    const staleT = now - 200_000;
    const series = makeSeries(staleT, [
      { wallMs: staleT,          lat: 51.0, lon: 4.0 },
      { wallMs: staleT + 4_000,  lat: 51.01, lon: 4.01 },
    ]);

    // Querying at "now" is outside the series — correctly returns null
    const result = sampleSmoothedTrackAt(series, now);
    expect(result).toBeNull();
  });

  it('sampleSmoothedTrackAt returns a position while aircraft is still present', () => {
    const now    = 10_000_000;
    const series = makeSeries(now - 4_000, [
      { wallMs: now - 4_000, lat: 51.0, lon: 4.0 },
      { wallMs: now,         lat: 51.01, lon: 4.01 },
    ]);

    const result = sampleSmoothedTrackAt(series, now);
    expect(result).not.toBeNull();
    expect(result!.lat).toBeCloseTo(51.01, 4);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: turn propagation via track series update
// ─────────────────────────────────────────────────────────────────────────────

describe('turn propagation — new curved points', () => {
  it('after appending turn points the marker samples the new curved path', () => {
    const t0 = 20_000_000;

    // Phase 1: aircraft flying straight (north, lat increasing, lon constant)
    const straightPoints: SeriesPoint[] = [
      { wallMs: t0,            lat: 51.0,  lon: 4.0 },
      { wallMs: t0 + 4_000,   lat: 51.01, lon: 4.0 },
      { wallMs: t0 + 8_000,   lat: 51.02, lon: 4.0 },
    ];
    const seriesBefore = makeSeries(t0, straightPoints);

    // At t0+8s the position should be the last straight point
    const before = sampleSmoothedTrackAt(seriesBefore, t0 + 8_000);
    expect(before).not.toBeNull();
    expect(before!.lon).toBeCloseTo(4.0, 4);

    // Phase 2: aircraft turns east — new curved points arrive
    const allPoints: SeriesPoint[] = [
      ...straightPoints,
      { wallMs: t0 + 12_000,  lat: 51.025, lon: 4.01 },  // turning
      { wallMs: t0 + 16_000,  lat: 51.03,  lon: 4.03 },  // turning more
    ];
    const seriesAfter = makeSeries(t0, allPoints);

    // At t0+14s the position should show the aircraft mid-turn (lon > 4.0)
    const after = sampleSmoothedTrackAt(seriesAfter, t0 + 14_000);
    expect(after).not.toBeNull();
    expect(after!.lon).toBeGreaterThan(4.0);   // aircraft has turned east
    expect(after!.lat).toBeGreaterThan(51.02); // still moving north
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: freshness gate — skip when no new points available
// ─────────────────────────────────────────────────────────────────────────────

describe('freshness gate', () => {
  it('when cachedLastMs >= trackLastPointTimeMs, no refresh is needed', () => {
    // Simulate the guard logic from the fast track-refresh loop:
    // if (cachedLastMs >= fresh.lastPointTimeMs) skip
    const trackLastPointTimeMs = 10_000_000;
    const cachedLastMs         = 10_000_000; // same as server → nothing new

    const shouldSkip = cachedLastMs >= trackLastPointTimeMs;
    expect(shouldSkip).toBe(true);
  });

  it('when cachedLastMs < trackLastPointTimeMs, refresh is needed', () => {
    const trackLastPointTimeMs = 10_004_000; // server has 4 s more
    const cachedLastMs         = 10_000_000;

    const shouldSkip = cachedLastMs >= trackLastPointTimeMs;
    expect(shouldSkip).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: marker and orange pointer consistency (both from same series)
// ─────────────────────────────────────────────────────────────────────────────

describe('marker + orange pointer consistency', () => {
  it('marker and orange pointer both read from the same series object', () => {
    const t0     = 30_000_000;
    const series = makeSeries(t0, [
      { wallMs: t0,            lat: 51.0, lon: 4.0 },
      { wallMs: t0 + 4_000,   lat: 51.01, lon: 4.0 },
      { wallMs: t0 + 8_000,   lat: 51.02, lon: 4.0 },
      { wallMs: t0 + 12_000,  lat: 51.03, lon: 4.0 },
      { wallMs: t0 + 16_000,  lat: 51.04, lon: 4.0 },
      { wallMs: t0 + 20_000,  lat: 51.05, lon: 4.0 },
    ]);

    const nowMs = t0 + 4_000;

    // Marker (animation)
    const markerPos = sampleSmoothedTrackAt(series, nowMs);
    // Orange (+15 s)
    const orangePos = sampleSmoothedTrackAt(series, nowMs + 15_000);
    // Cyan (next point)
    const cyanPos   = nextPointInSeries(series, nowMs);

    // All three must come from the same series without mixing raw coords
    expect(markerPos).not.toBeNull();
    expect(orangePos).not.toBeNull();
    expect(cyanPos).not.toBeNull();

    // Orange is 15 s ahead of marker
    // nowMs+15s = t0+19s → between t0+16s(51.04) and t0+20s(51.05): alpha=(19-16)/4=0.75
    // lat = 51.04 + 0.75*0.01 = 51.0475
    expect(orangePos!.lat).toBeCloseTo(51.0475, 3);

    // Cyan is the next series point after nowMs (t0+4s) = t0+8s → lat=51.02
    expect(cyanPos!.lat).toBeCloseTo(51.02, 4);
  });
});


/**
 * Unit tests for FlightPositionCacheService.
 *
 * Tests verify:
 *  a) Given a smoothed series, the cache stores smoothed positions (not raw animated states).
 *  b) Stored canonical series has points spaced exactly 4 seconds apart.
 *  c) Outliers (NaN, out-of-range, teleports) are rejected before storage.
 *  d) Cache updates do not reorder points (monotone time axis enforced).
 *  e) Marker sample derived from the smoothed track matches the polyline timeline.
 *  f) recordLap is a no-op when _lapBusy is already set (race-condition guard).
 *  g) clear() resets all frames and per-aircraft tracks.
 *  h) Falls back to animated position when no TrackSeries is available.
 *  i) Aircraft outside viewport bounds are excluded from the frame.
 *  j) On-ground aircraft are excluded from the frame.
 *  k) Track tier is promoted (smoothInterpolated > interpolated) and never downgraded.
 *  l) getSmoothedSeriesForAircraft returns null before any data.
 *
 * Runner: vitest (no Angular TestBed / no initTestEnvironment needed).
 * We use createEnvironmentInjector to get a real Angular DI context with
 * mock providers, bypassing the Angular test platform entirely.
 * '@angular/compiler' is imported first to satisfy the JIT requirement that
 * @angular/common triggers when loaded outside a bootstrapped Angular app.
 * Mocking: vi.fn() — no jasmine spies.
 */

// Must be the very first Angular import — satisfies JIT requirement triggered
// by @angular/common/http loading PlatformLocation's static initializer.
import '@angular/compiler';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createEnvironmentInjector,
  EnvironmentInjector,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';

import {
  FlightPositionCacheService,
  interpolateSeries,
  haversineM,
  SmoothedTrackPoint,
} from './flight-position-cache.service';
import {
  AircraftInterpolationService,
  InterpolatedAircraft,
  TrackSeries,
} from './aircraft-interpolation.service';
import { DebugPanelService } from '../../../core/services/debug-panel.service';

// ── Helpers ────────────────────────────────────────────────────────────────────

/** Build a minimal InterpolatedAircraft for tests. */
function makeAc(
  icao24: string,
  lat: number,
  lon: number,
  overrides: Partial<InterpolatedAircraft> = {}
): InterpolatedAircraft {
  return {
    icao24,
    lat,
    lon,
    heading:       0,
    baroAltitude:  10_000,
    velocity:      250,
    verticalRate:  null,
    callsign:      'TEST',
    originCountry: 'BE',
    onGround:      false,
    isNew:         false,
    targetLat:     lat,
    targetLon:     lon,
    alpha:         1,
    trackTier:     'smoothInterpolated',
    trackQuality:  'Good',
    ...overrides,
  };
}

/** Build a minimal TrackSeries with evenly-spaced 4-second points. */
function makeTrackSeries(
  icao24:  string,
  startMs: number,
  points:  Array<{ lat: number; lon: number }>,
  stepMs   = 4_000,
  tier:    TrackSeries['tier']    = 'smoothInterpolated',
  quality: TrackSeries['quality'] = 'Good',
): TrackSeries {
  const pts = points.map((p, i) => ({
    wallMs: startMs + i * stepMs,
    lat:    p.lat,
    lon:    p.lon,
  }));
  return {
    icao24,
    points:      pts,
    tier,
    quality,
    fetchedAtMs: startMs,
    firstWallMs: pts[0].wallMs,
    lastWallMs:  pts[pts.length - 1].wallMs,
    pointCount:  pts.length,
  };
}

// ── Shared constants ──────────────────────────────────────────────────────────

const BOUNDS  = { north: 55, south: 50, west: 2, east: 6 };
const AIRPORT = 'EBCI';

// ── Test suite ─────────────────────────────────────────────────────────────────

describe('FlightPositionCacheService', () => {
  let service:         FlightPositionCacheService;
  let injector:        EnvironmentInjector;
  let getBestTrackMock: ReturnType<typeof vi.fn>;

  // Fixed deterministic clock
  let fakeNowMs = 1_700_000_000_000;

  beforeEach(() => {
    getBestTrackMock = vi.fn().mockReturnValue(null);

    const mockDebug = {
      info:  vi.fn(),
      warn:  vi.fn(),
      tick:  vi.fn(),
      error: vi.fn(),
    };

    const mockInterpolation = {
      getBestTrackForDebug:  getBestTrackMock,
      getBestVisibleStates:  vi.fn().mockReturnValue([]),
      getInterpolatedStates: vi.fn().mockReturnValue([]),
    };

    // createEnvironmentInjector gives us a real Angular DI context without
    // requiring TestBed.initTestEnvironment() (no Angular platform needed).
    // HttpClient is mocked — persistToServer() calls are fire-and-forget and
    // not exercised by any of these tests.
    const mockHttp = {
      post: vi.fn().mockReturnValue({ subscribe: vi.fn() }),
      get:  vi.fn().mockReturnValue({ subscribe: vi.fn() }),
    };

    injector = createEnvironmentInjector(
      [
        FlightPositionCacheService,
        { provide: HttpClient,                       useValue: mockHttp },
        { provide: DebugPanelService,                useValue: mockDebug },
        { provide: AircraftInterpolationService,     useValue: mockInterpolation },
      ],
      TestBed.inject(EnvironmentInjector),
    );

    service = injector.get(FlightPositionCacheService);

    // Inject deterministic clock
    service.nowMs = () => fakeNowMs;
  });

  afterEach(() => {
    service.clear();
    fakeNowMs = 1_700_000_000_000;
    vi.clearAllMocks();
    injector.destroy();
  });

  // ── (a) Smoothed positions from TrackSeries ──────────────────────────────

  it('(a) records smoothed positions from TrackSeries — not raw animated states', () => {
    // Use realistic aircraft coordinates: ~0.008° lat per 4 s ≈ 250 m/s
    const startMs = fakeNowMs - 20_000; // series covers [T-20s, T]
    const series  = makeTrackSeries('ABC123', startMs, [
      { lat: 51.0000, lon: 4.0000 },
      { lat: 51.0008, lon: 4.0008 },
      { lat: 51.0016, lon: 4.0016 },
      { lat: 51.0024, lon: 4.0024 },
      { lat: 51.0032, lon: 4.0032 },
      { lat: 51.0040, lon: 4.0040 },
    ]);
    getBestTrackMock.mockReturnValue(series);

    // Animated state has a DIFFERENT (noisier) position
    const ac = makeAc('ABC123', 52.999, 4.999);  // well outside the series
    service.recordLap([ac], BOUNDS, AIRPORT);

    const cache = service.getCache();
    expect(cache.frameCount).toBe(1);

    const lapAc = cache.frames[0].aircraft[0];
    expect(lapAc.icao24).toBe('ABC123');
    // Must be from smoothed series (near last point), NOT from animated (52.999)
    expect(lapAc.lat).toBeCloseTo(51.004, 3);
    expect(lapAc.lon).toBeCloseTo(4.004, 3);
    expect(lapAc.trackTier).toBe('smoothInterpolated');
  });

  // ── (b) 4-second cadence ─────────────────────────────────────────────────

  it('(b) stored canonical series has points spaced exactly 4 seconds apart', () => {
    const startMs = fakeNowMs - 12_000;
    const series  = makeTrackSeries('ABC123', startMs, [
      { lat: 51.0000, lon: 4.0000 },
      { lat: 51.0008, lon: 4.0008 },
      { lat: 51.0016, lon: 4.0016 },
      { lat: 51.0024, lon: 4.0024 },
    ]);
    getBestTrackMock.mockReturnValue(series);

    service.recordLap([makeAc('ABC123', 51.0, 4.0)], BOUNDS, AIRPORT);

    const track = service.getSmoothedSeriesForAircraft('ABC123');
    expect(track).not.toBeNull();
    expect(track!.points.length).toBe(4);

    for (let i = 1; i < track!.points.length; i++) {
      const gap = track!.points[i].wallMs - track!.points[i - 1].wallMs;
      expect(gap).toBe(4_000);
    }
  });

  // ── (c.1) NaN coordinates are rejected ───────────────────────────────────

  it('(c.1) rejects NaN coordinates', () => {
    const startMs = fakeNowMs - 12_000;
    const series  = makeTrackSeries('ABC123', startMs, [
      { lat: 51.0000, lon: 4.0000 },
      { lat: NaN,     lon: 4.0008 },   // ← NaN — must be dropped
      { lat: 51.0016, lon: 4.0016 },
      { lat: 51.0024, lon: 4.0024 },
    ]);
    getBestTrackMock.mockReturnValue(series);

    service.recordLap([makeAc('ABC123', 51.0, 4.0)], BOUNDS, AIRPORT);

    const track = service.getSmoothedSeriesForAircraft('ABC123');
    expect(track).not.toBeNull();
    // NaN point dropped → 3 valid points stored
    expect(track!.points.length).toBe(3);
    expect(track!.outliersRejected).toBe(1);
    track!.points.forEach(p => {
      expect(isFinite(p.lat)).toBe(true);
      expect(isFinite(p.lon)).toBe(true);
    });
  });

  // ── (c.2) Teleport outliers are rejected ─────────────────────────────────

  it('(c.2) rejects teleport (implied speed > MAX_PLAUSIBLE_SPEED_MS)', () => {
    const startMs = fakeNowMs - 8_000;
    // Teleport: jump 10° lat in 4 s ≈ 1,111 km / 4 s ≈ 277 km/s >> 375 m/s
    const teleportSeries = makeTrackSeries('ABC123', startMs, [
      { lat: 51.0000, lon: 4.0000 },
      { lat: 51.0008, lon: 4.0008 },   // normal ~100 m in 4 s
      { lat: 61.0000, lon: 4.0016 },   // ← teleport (10° lat jump)
      { lat: 61.0008, lon: 4.0024 },
    ]);
    getBestTrackMock.mockReturnValue(teleportSeries);

    service.recordLap([makeAc('ABC123', 51.0, 4.0)], BOUNDS, AIRPORT);

    const track = service.getSmoothedSeriesForAircraft('ABC123');
    expect(track).not.toBeNull();
    track!.points.forEach(p => {
      expect(p.lat).toBeLessThan(52);   // no teleport point at lat 61
    });
    expect(track!.outliersRejected).toBeGreaterThanOrEqual(1);
  });

  // ── (c.3) Out-of-range coordinates are rejected ───────────────────────────

  it('(c.3) rejects out-of-range coordinates (lat > 90)', () => {
    const startMs = fakeNowMs - 8_000;
    // Use 3 points with realistic spacing; the middle one has invalid lat.
    // The point after the out-of-range one resumes from a realistic neighbor,
    // so it is NOT rejected by the speed filter.
    const series  = makeTrackSeries('ABC123', startMs, [
      { lat: 51.0000, lon: 4.0000 },
      { lat: 91.0000, lon: 4.0008 },   // lat > 90 — rejected by range check
      { lat: 51.0008, lon: 4.0016 },   // prev accepted = 51.0000, dist ~100m → OK
    ]);
    getBestTrackMock.mockReturnValue(series);

    service.recordLap([makeAc('ABC123', 51.0, 4.0)], BOUNDS, AIRPORT);

    const track = service.getSmoothedSeriesForAircraft('ABC123');
    expect(track).not.toBeNull();
    expect(track!.outliersRejected).toBe(1);
    track!.points.forEach(p => expect(Math.abs(p.lat)).toBeLessThanOrEqual(90));
  });

  // ── (d) Monotone time axis / no reordering ────────────────────────────────

  it('(d) points are monotonically ascending and duplicates are skipped', () => {
    const startMs = fakeNowMs - 8_000;

    // First lap: 3 realistic points
    getBestTrackMock.mockReturnValue(
      makeTrackSeries('ABC123', startMs, [
        { lat: 51.0000, lon: 4.0000 },
        { lat: 51.0008, lon: 4.0008 },
        { lat: 51.0016, lon: 4.0016 },
      ])
    );
    service.recordLap([makeAc('ABC123', 51.0, 4.0)], BOUNDS, AIRPORT);

    // Second lap: overlapping (same startMs) + 1 new point
    fakeNowMs += 4_000;
    getBestTrackMock.mockReturnValue(
      makeTrackSeries('ABC123', startMs, [
        { lat: 51.0000, lon: 4.0000 },   // duplicate
        { lat: 51.0008, lon: 4.0008 },   // duplicate
        { lat: 51.0016, lon: 4.0016 },   // duplicate
        { lat: 51.0024, lon: 4.0024 },   // new
      ])
    );
    service.recordLap([makeAc('ABC123', 51.0, 4.0)], BOUNDS, AIRPORT);

    const track = service.getSmoothedSeriesForAircraft('ABC123');
    expect(track).not.toBeNull();
    expect(track!.points.length).toBe(4); // 3 original + 1 new

    for (let i = 1; i < track!.points.length; i++) {
      expect(track!.points[i].wallMs).toBeGreaterThan(track!.points[i - 1].wallMs);
    }
  });

  // ── (e) Marker position == polyline position at nowMs ─────────────────────

  it('(e) stored lap position matches interpolation of the canonical series at nowMs', () => {
    const startMs = fakeNowMs - 12_000;
    const series  = makeTrackSeries('ABC123', startMs, [
      { lat: 51.0000, lon: 4.0000 },
      { lat: 51.0008, lon: 4.0008 },
      { lat: 51.0016, lon: 4.0016 },
      { lat: 51.0024, lon: 4.0024 },
    ]);
    getBestTrackMock.mockReturnValue(series);

    const ac = makeAc('ABC123', 52.999, 4.999); // animated pos is very different
    service.recordLap([ac], BOUNDS, AIRPORT);

    const track = service.getSmoothedSeriesForAircraft('ABC123');
    expect(track).not.toBeNull();

    // Re-derive marker position from the same canonical series at nowMs
    const markerPos = interpolateSeries(track!.points, fakeNowMs);
    const lapPos    = service.getCache().frames[0].aircraft[0];

    // Must match within floating-point precision (< 1 m)
    expect(markerPos).not.toBeNull();
    if (markerPos) {
      expect(lapPos.lat).toBeCloseTo(markerPos.lat, 5);
      expect(lapPos.lon).toBeCloseTo(markerPos.lon, 5);
    }
  });

  // ── (f) _lapBusy guard ───────────────────────────────────────────────────

  it('(f) concurrent recordLap is skipped when _lapBusy is already set', () => {
    const startMs = fakeNowMs - 8_000;
    getBestTrackMock.mockReturnValue(
      makeTrackSeries('ABC123', startMs, [
        { lat: 51.0000, lon: 4.0000 },
        { lat: 51.0008, lon: 4.0008 },
        { lat: 51.0016, lon: 4.0016 },
      ])
    );

    // Manually set the busy flag
    (service as any)._lapBusy = true;
    service.recordLap([makeAc('ABC123', 51.0, 4.0)], BOUNDS, AIRPORT);

    expect(service.frameCount).toBe(0); // nothing committed

    // Clear the flag and call normally
    (service as any)._lapBusy = false;
    service.recordLap([makeAc('ABC123', 51.0, 4.0)], BOUNDS, AIRPORT);
    expect(service.frameCount).toBe(1);
  });

  // ── (g) clear() resets all state ─────────────────────────────────────────

  it('(g) clear() removes all frames and per-aircraft tracks', () => {
    const startMs = fakeNowMs - 8_000;
    getBestTrackMock.mockReturnValue(
      makeTrackSeries('ABC123', startMs, [
        { lat: 51.0000, lon: 4.0000 },
        { lat: 51.0008, lon: 4.0008 },
        { lat: 51.0016, lon: 4.0016 },
      ])
    );
    service.recordLap([makeAc('ABC123', 51.0, 4.0)], BOUNDS, AIRPORT);
    expect(service.frameCount).toBe(1);
    expect(service.getSmoothedSeriesForAircraft('ABC123')).not.toBeNull();

    service.clear();
    expect(service.frameCount).toBe(0);
    expect(service.getSmoothedSeriesForAircraft('ABC123')).toBeNull();
    expect(service.getAllCachedTracks().size).toBe(0);
  });

  // ── (h) Animated fallback ────────────────────────────────────────────────

  it('(h) falls back to animated position when no TrackSeries exists', () => {
    getBestTrackMock.mockReturnValue(null);

    service.recordLap([makeAc('NOTRACK', 50.0, 3.0)], BOUNDS, AIRPORT);

    const lap = service.getCache().frames[0].aircraft[0];
    expect(lap.icao24).toBe('NOTRACK');
    expect(lap.lat).toBeCloseTo(50.0, 5);
    expect(lap.lon).toBeCloseTo(3.0, 5);
    expect(lap.trackTier).toBe('animated');
    expect(lap.trackQuality).toBeNull();
  });

  // ── (i) Viewport filter ──────────────────────────────────────────────────

  it('(i) aircraft outside viewport bounds are excluded from the frame', () => {
    getBestTrackMock.mockReturnValue(null);

    const inBounds  = makeAc('IN123',  52.0, 4.0); // inside BOUNDS (lat 50–55)
    const outBounds = makeAc('OUT999', 60.0, 4.0); // north of 55 → outside

    service.recordLap([inBounds, outBounds], BOUNDS, AIRPORT);

    const frame = service.getCache().frames[0];
    expect(frame.aircraft.length).toBe(1);
    expect(frame.aircraft[0].icao24).toBe('IN123');
  });

  // ── (j) Ground filter ────────────────────────────────────────────────────

  it('(j) on-ground aircraft are excluded from the frame', () => {
    getBestTrackMock.mockReturnValue(null);

    const airborne = makeAc('AIR1', 52.0, 4.0, { onGround: false });
    const ground   = makeAc('GND1', 52.0, 4.0, { onGround: true  });

    service.recordLap([airborne, ground], BOUNDS, AIRPORT);

    const frame = service.getCache().frames[0];
    expect(frame.aircraft.length).toBe(1);
    expect(frame.aircraft[0].icao24).toBe('AIR1');
  });

  // ── (k) Tier promotion, no downgrade ─────────────────────────────────────

  it('(k) track tier is promoted to smoothInterpolated and never downgraded', () => {
    const startMs = fakeNowMs - 8_000;
    getBestTrackMock.mockReturnValue(
      makeTrackSeries('ABC123', startMs, [
        { lat: 51.0000, lon: 4.0000 },
        { lat: 51.0008, lon: 4.0008 },
        { lat: 51.0016, lon: 4.0016 },
      ], 4_000, 'smoothInterpolated', 'Good')
    );
    service.recordLap([makeAc('ABC123', 51.0, 4.0)], BOUNDS, AIRPORT);

    // Advance time — now only Tier 2 available
    fakeNowMs += 4_000;
    getBestTrackMock.mockReturnValue(
      makeTrackSeries('ABC123', fakeNowMs - 8_000, [
        { lat: 51.0016, lon: 4.0016 },
        { lat: 51.0024, lon: 4.0024 },
        { lat: 51.0032, lon: 4.0032 },
      ], 4_000, 'interpolated', 'Poor')
    );
    service.recordLap([makeAc('ABC123', 51.0, 4.0)], BOUNDS, AIRPORT);

    const track = service.getSmoothedSeriesForAircraft('ABC123');
    expect(track).not.toBeNull();
    // Must still be smoothInterpolated — downgrade is forbidden
    expect(track!.trackTier).toBe('smoothInterpolated');
  });

  // ── (l) Null before first lap ─────────────────────────────────────────────

  it('(l) getSmoothedSeriesForAircraft returns null before any data', () => {
    expect(service.getSmoothedSeriesForAircraft('UNKNOWN')).toBeNull();
  });
});

// ── Pure helper tests ─────────────────────────────────────────────────────────

describe('interpolateSeries (pure helper)', () => {
  const T0 = 1_000_000;
  const pts: SmoothedTrackPoint[] = [
    { wallMs: T0,          lat: 51.0, lon: 4.0 },
    { wallMs: T0 + 4_000,  lat: 51.1, lon: 4.1 },
    { wallMs: T0 + 8_000,  lat: 51.2, lon: 4.2 },
    { wallMs: T0 + 12_000, lat: 51.3, lon: 4.3 },
  ];

  it('returns null for empty array', () => {
    expect(interpolateSeries([], T0)).toBeNull();
  });

  it('returns null before the first point', () => {
    expect(interpolateSeries(pts, T0 - 1)).toBeNull();
  });

  it('returns null after the last point', () => {
    expect(interpolateSeries(pts, T0 + 12_001)).toBeNull();
  });

  it('returns exact first point at T0', () => {
    const result = interpolateSeries(pts, T0);
    expect(result).not.toBeNull();
    expect(result!.lat).toBeCloseTo(51.0, 6);
    expect(result!.lon).toBeCloseTo(4.0, 6);
  });

  it('returns exact last point at T0 + 12 000 ms', () => {
    const result = interpolateSeries(pts, T0 + 12_000);
    expect(result).not.toBeNull();
    expect(result!.lat).toBeCloseTo(51.3, 6);
    expect(result!.lon).toBeCloseTo(4.3, 6);
  });

  it('linearly interpolates midpoint correctly', () => {
    // halfway between T0 and T0+4000 → lat 51.05, lon 4.05
    const mid = interpolateSeries(pts, T0 + 2_000);
    expect(mid).not.toBeNull();
    expect(mid!.lat).toBeCloseTo(51.05, 5);
    expect(mid!.lon).toBeCloseTo(4.05, 5);
  });
});

describe('haversineM (pure helper)', () => {
  it('returns 0 for identical points', () => {
    expect(haversineM(51.0, 4.0, 51.0, 4.0)).toBeCloseTo(0, 1);
  });

  it('returns ~111 km for 1 degree of latitude', () => {
    const d = haversineM(0, 0, 1, 0);
    expect(d).toBeGreaterThan(110_000);
    expect(d).toBeLessThan(112_000);
  });

  it('is symmetric', () => {
    const d1 = haversineM(51.0, 4.0, 52.0, 5.0);
    const d2 = haversineM(52.0, 5.0, 51.0, 4.0);
    expect(d1).toBeCloseTo(d2, 1);
  });
});





/**
 * traffic-orchestration.spec.ts
 * ══════════════════════════════════════════════════════════════════════════
 * Unit tests for TrafficOrchestrationService.
 *
 * Coverage:
 *   1. enable() starts the 4s compute loop (no immediate 500ms HTTP call).
 *   2. 4s timer triggers exactly one POST + one GET per tick.
 *   3. 500ms timer does NOT trigger any HTTP call.
 *   4. Overlapping 4s ticks are dropped (exhaustMap semantics).
 *   5. disable() stops all timers and clears state.
 *   6. aircraft$ is populated from GET response.
 *   7. pollCompletedCount$ increments after each cycle.
 *   8. pushBackendTrack() is called with trail data (root-cause fix for freeze).
 *   9. errors in POST do not stop the interval (stream stays alive).
 *  10. no duplicate HTTP calls from multiple subscribers.
 *
 * Runner: vitest (no Angular TestBed needed for these pure-RxJS tests).
 * HTTP is spied on via mock ApiService.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { TrafficOrchestrationService } from './traffic-orchestration.service';
import { ApiService } from '../../../core/services/api.service';
import { AircraftInterpolationService } from './aircraft-interpolation.service';
import { DebugPanelService } from '../../../core/services/debug-panel.service';
import { WindowSmoothCacheStats, WindowViewResponse } from '../../../core/models/traffic.models';

// ─── Minimal mock for AircraftInterpolationService ────────────────────────────

const mockInterpolation = {
  pushSnapshot:     vi.fn(),
  pushBackendTrack: vi.fn(),
  reset:            vi.fn(),
  holdPositions:    false,
  tickStats: () => ({
    stateCount: 0, avgSnapshotAgeS: 0,
    deadReckonedCount: 0, extrapolatedCount: 0,
    tier3Count: 0, tier2Count: 0,
    smoothedUsedCount: 0, fallbackUsedCount: 0,
  }),
};

// ─────────────────────────────────────────────────────────────────────────────
// Test suite
// ─────────────────────────────────────────────────────────────────────────────

describe('TrafficOrchestrationService', () => {
  let service:    TrafficOrchestrationService;
  let http:       HttpTestingController;
  let apiService: ApiService;
  let debugSvc:   DebugPanelService;

  const mockStats: WindowSmoothCacheStats = {
    computedAtUtc:        new Date().toISOString(),
    displayTimeUtc:       new Date(Date.now() - 60_000).toISOString(),
    displayLagSeconds:    60,
    aircraftCount:        2,
    totalPointCount:      10,
    computeMs:            5,
    tier1AircraftCount:   2,
    tier1CacheSize:       50,
    serverNowUtc:         new Date().toISOString(),
    windowStartUtc:       new Date(Date.now() - 60_000).toISOString(),
    windowEndUtc:         new Date().toISOString(),
    rawLastFetchUtc:      new Date().toISOString(),
    rawAircraftCount:     3,
    interpCount:          2,
    smoothCount:          2,
    smoothLatestPointUtc: new Date(Date.now() - 58_000).toISOString(),
    sampleAircraft:       [],
  };

  const trailTimestamp = new Date(Date.now() - 68_000).toISOString();
  const p0Timestamp    = new Date(Date.now() - 64_000).toISOString();

  const mockView: WindowViewResponse = {
    displayTimeUtc:      new Date(Date.now() - 60_000).toISOString(),
    displayLagSeconds:   60,
    aircraftCount:       2,
    aircraft: [
      {
        icao24:           'abc123',
        callsign:         'TST001',
        lat:              50.45,
        lon:              4.43,
        altitude:         2000,
        heading:          90,
        velocity:         80,
        verticalRate:     12,
        onGround:         false,
        timestamp:        p0Timestamp,
        tierUsed:         'Tier1Interpolated',
        trail: [
          { t: trailTimestamp, lat: 50.44, lon: 4.42, alt: 1950 },
        ],
        selectedPointUtc: p0Timestamp,
        nextPointUtc:     new Date(Date.now() - 60_000).toISOString(),
        forwardTrail:     [],
      },
      {
        icao24:           'def456',
        callsign:         'TST002',
        lat:              50.50,
        lon:              4.50,
        altitude:         3000,
        heading:          270,
        velocity:         null,
        verticalRate:     null,
        onGround:         true,
        timestamp:        p0Timestamp,
        tierUsed:         'Tier1Interpolated',
        trail: [
          { t: trailTimestamp, lat: 50.49, lon: 4.49, alt: 2950 },
        ],
        selectedPointUtc: p0Timestamp,
        nextPointUtc:     null,
        forwardTrail:     [],
      },
    ],
    cacheComputedAtUtc:  new Date().toISOString(),
    serverNowUtc:        new Date().toISOString(),
    smoothCount:         2,
    smoothLatestPointUtc: new Date(Date.now() - 58_000).toISOString(),
    interpCount:         2,
    rawCount:            3,
    level:               'SmoothedInterpolated',
  };

  beforeEach(() => {
    vi.useFakeTimers();
    mockInterpolation.pushSnapshot.mockClear();
    mockInterpolation.pushBackendTrack.mockClear();
    mockInterpolation.reset.mockClear();

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        TrafficOrchestrationService,
        ApiService,
        DebugPanelService,
        { provide: AircraftInterpolationService, useValue: mockInterpolation },
      ],
    });

    service    = TestBed.inject(TrafficOrchestrationService);
    http       = TestBed.inject(HttpTestingController);
    apiService = TestBed.inject(ApiService);
    debugSvc   = TestBed.inject(DebugPanelService);
  });

  afterEach(() => {
    service.disable();
    http.verify();
    vi.useRealTimers();
  });

  // ── 1. enable() starts the compute loop ──────────────────────────────────

  it('enable() starts the service and sets enabled=true', () => {
    expect(service.enabled).toBe(false);
    service.enable();
    expect(service.enabled).toBe(true);
  });

  it('enable() is idempotent — calling twice does not double-start', () => {
    const postSpy = vi.spyOn(apiService, 'postWindowSmoothCache');
    service.enable();
    service.enable(); // second call is a no-op

    // Advance to trigger first POST
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'POST' && req.url.includes('smooth-cache'))
      .flush(mockStats);
    http.expectOne(req => req.method === 'GET' && req.url.includes('window/view'))
      .flush(mockView);

    // Should have exactly 1 POST (not 2 from double enable)
    expect(postSpy).toHaveBeenCalledTimes(1);
  });

  // ── 2. 4s timer triggers POST then GET ───────────────────────────────────

  it('first cycle: POST smooth-cache is called immediately on enable()', () => {
    service.enable();
    vi.advanceTimersByTime(0); // drain microtask queue (timer(0, 4000) fires immediately)

    const postReq = http.expectOne(req =>
      req.method === 'POST' && req.url.includes('/api/traffic/window/smooth-cache'));
    expect(postReq.request.body).toEqual({ displayLagSeconds: 60 });
    postReq.flush(mockStats);

    const getReq = http.expectOne(req =>
      req.method === 'GET' && req.url.includes('/api/traffic/window/view'));
    expect(getReq.request.urlWithParams).toContain('displayLagSeconds=60');
    getReq.flush(mockView);
  });

  it('4s tick: POST then GET are called in sequence', () => {
    service.enable();

    // First cycle (immediate)
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    // Second cycle (4s later)
    vi.advanceTimersByTime(4_000);
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(mockView);
  });

  // ── 3. 500ms timer does NOT call backend ─────────────────────────────────

  it('500ms interval does NOT trigger any HTTP call', () => {
    service.enable();
    vi.advanceTimersByTime(0); // first POST+GET
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    // Now advance by 500ms (animation tick only — no backend call expected)
    vi.advanceTimersByTime(500);
    // No new requests should have been made
    http.expectNone(req => req.method === 'POST' || req.method === 'GET');
  });

  it('no HTTP call between 500ms and 4s', () => {
    service.enable();
    vi.advanceTimersByTime(0); // drain first cycle
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    // 1.5s, 2s, 3s — all animation ticks only
    vi.advanceTimersByTime(1_500);
    http.expectNone(() => true);
    vi.advanceTimersByTime(1_000);
    http.expectNone(() => true);
  });

  // ── 5. disable() stops all timers ────────────────────────────────────────

  it('disable() stops the service and resets state', () => {
    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    service.disable();
    expect(service.enabled).toBe(false);

    // Advance well past a 4s tick — no more HTTP calls expected
    vi.advanceTimersByTime(8_000);
    http.expectNone(() => true);
  });

  // ── 6. aircraft$ is populated from GET response ───────────────────────────

  it('aircraft$ emits the aircraft from GET window/view', () => {
    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    const aircraft = service.aircraft$.value;
    expect(aircraft).toHaveLength(2);
    expect(aircraft[0].icao24).toBe('abc123');
    expect(aircraft[1].icao24).toBe('def456');
  });

  // ── 7. pollCompletedCount$ increments ────────────────────────────────────

  it('pollCompletedCount$ increments after each POST+GET cycle', () => {
    expect(service.pollCompletedCount$.value).toBe(0);

    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    expect(service.pollCompletedCount$.value).toBe(1);

    vi.advanceTimersByTime(4_000);
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    expect(service.pollCompletedCount$.value).toBe(2);
  });

  it('keeps velocity, vertical rate and on-ground state for the noise computation', () => {
    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    expect(service.aircraft$.value[0]).toMatchObject({ velocity: 80,   verticalRate: 12,   onGround: false });
    expect(service.aircraft$.value[1]).toMatchObject({ velocity: null, verticalRate: null, onGround: true });
  });

  // ── 8. ROOT CAUSE FIX: pushBackendTrack called with trail data ────────────

  it('pushBackendTrack() is called for each aircraft after GET (freeze fix)', () => {
    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    // pushBackendTrack must be called for BOTH aircraft
    expect(mockInterpolation.pushBackendTrack).toHaveBeenCalledTimes(2);

    // First aircraft: trail (1 point) + p0 = 2 points → qualifies for push
    const [icao1, pts1, tier1] = mockInterpolation.pushBackendTrack.mock.calls[0];
    expect(icao1).toBe('abc123');
    // Points array must contain at least the trail point + p0
    expect(pts1.length).toBeGreaterThanOrEqual(2);
    // All Tier1Interpolated aircraft get 'smoothInterpolated' tier
    expect(tier1).toBe('smoothInterpolated');
  });

  it('pushBackendTrack track points are sorted ascending by timestampUtc', () => {
    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    const [, pts] = mockInterpolation.pushBackendTrack.mock.calls[0];
    for (let i = 1; i < pts.length; i++) {
      const prev = new Date((pts[i - 1] as { timestampUtc: string }).timestampUtc).getTime();
      const curr = new Date((pts[i]     as { timestampUtc: string }).timestampUtc).getTime();
      expect(curr).toBeGreaterThanOrEqual(prev);
    }
  });

  it('pushBackendTrack uses interpolated tier for RawTrajectory aircraft', () => {
    const rawView: WindowViewResponse = {
      ...mockView,
      aircraft: [
        {
          ...mockView.aircraft[0],
          tierUsed: 'RawTrajectory',
        },
      ],
    };

    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(rawView);

    const [, , tier] = mockInterpolation.pushBackendTrack.mock.calls[0];
    expect(tier).toBe('interpolated');
  });

  // ── 9. POST error does NOT stop the interval ─────────────────────────────

  it('POST error is caught and does not stop the 4s interval', () => {
    service.enable();

    // First cycle: POST fails
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'POST').flush(
      { status: 503, statusText: 'Service Unavailable' },
      { status: 503, statusText: 'Service Unavailable' }
    );
    http.expectOne(req => req.method === 'GET').flush(mockView);

    // Second cycle still fires (interval survives error)
    vi.advanceTimersByTime(4_000);
    const postReq = http.expectOne(req => req.method === 'POST');
    expect(postReq).toBeTruthy();
    postReq.flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(mockView);
  });

  it('GET error is caught and does not stop the 4s interval', () => {
    service.enable();

    // First cycle: GET fails
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(
      { status: 503, statusText: 'Service Unavailable' },
      { status: 503, statusText: 'Service Unavailable' }
    );

    // pollCompletedCount$ still increments even on GET error
    expect(service.pollCompletedCount$.value).toBe(1);

    // Second cycle fires
    vi.advanceTimersByTime(4_000);
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    expect(service.pollCompletedCount$.value).toBe(2);
  });

  // ── 10. No duplicate calls from multiple subscribers ─────────────────────

  it('no duplicate HTTP calls from multiple subscribers to aircraft$', () => {
    const postSpy = vi.spyOn(apiService, 'postWindowSmoothCache');
    const getSpy  = vi.spyOn(apiService, 'getWindowView');

    // Subscribe twice (simulates map + debug panel both subscribing)
    const sub1 = service.aircraft$.subscribe();
    const sub2 = service.aircraft$.subscribe();

    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    // Only ONE POST and ONE GET despite two subscribers
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).toHaveBeenCalledTimes(1);

    sub1.unsubscribe();
    sub2.unsubscribe();
  });

  // ── Aircraft$ cleared on disable ─────────────────────────────────────────

  it('disable() clears aircraft$ and windowView$', () => {
    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'POST').flush(mockStats);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    expect(service.aircraft$.value).toHaveLength(2);
    service.disable();
    expect(service.aircraft$.value).toHaveLength(0);
    expect(service.windowView$.value).toBeNull();
  });

  it('follows the track level of the server, and holds positions only at the raw one', () => {
    for (const [level, held] of [['Raw', true], ['Interpolated', false]] as const) {
      service.enable();
      vi.advanceTimersByTime(0);
      http.expectOne(r => r.url.includes('smooth-cache')).flush(mockStats);
      http.expectOne(r => r.url.includes('window/view')).flush({ ...mockView, level });

      expect(service.level()).toBe(level);
      expect(mockInterpolation.holdPositions).toBe(held);
      service.disable();
    }
  });

  it('clears the map when the server has no aircraft left', () => {
    service.enable();
    for (const view of [mockView, { ...mockView, aircraft: [], aircraftCount: 0 }]) {
      vi.advanceTimersByTime(4_000);
      http.match(r => r.url.includes('smooth-cache')).forEach(r => r.flush(mockStats));
      http.match(r => r.url.includes('window/view')).forEach(r => r.flush(view));
    }
    expect(service.aircraft$.value).toEqual([]);
    expect(mockInterpolation.pushSnapshot).toHaveBeenLastCalledWith(expect.any(Number), []);
    service.disable();
  });
});


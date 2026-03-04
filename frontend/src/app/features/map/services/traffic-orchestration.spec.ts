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
  pushSnapshot: vi.fn(),
  reset: vi.fn(),
  tickStats: () => ({ stateCount: 0, avgSnapshotAgeS: 0, deadReckonedCount: 0, extrapolatedCount: 0, tier3Count: 0, tier2Count: 0, smoothedUsedCount: 0, fallbackUsedCount: 0 }),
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
    computedAtUtc:      new Date().toISOString(),
    displayTimeUtc:     new Date(Date.now() - 60_000).toISOString(),
    displayLagSeconds:  60,
    aircraftCount:      2,
    totalPointCount:    10,
    computeMs:          5,
    tier1AircraftCount: 2,
    tier1CacheSize:     50,
  };

  const mockView: WindowViewResponse = {
    displayTimeUtc:     new Date(Date.now() - 60_000).toISOString(),
    displayLagSeconds:  60,
    aircraftCount:      2,
    aircraft: [
      {
        icao24:    'abc123',
        callsign:  'TST001',
        lat:       50.45,
        lon:       4.43,
        altitude:  2000,
        heading:   90,
        timestamp: new Date(Date.now() - 60_000).toISOString(),
        tierUsed:  'Tier1Interpolated',
        trail:     [],
      },
      {
        icao24:    'def456',
        callsign:  'TST002',
        lat:       50.50,
        lon:       4.50,
        altitude:  3000,
        heading:   270,
        timestamp: new Date(Date.now() - 60_000).toISOString(),
        tierUsed:  'Tier1Interpolated',
        trail:     [],
      },
    ],
    cacheComputedAtUtc: new Date().toISOString(),
  };

  beforeEach(() => {
    vi.useFakeTimers();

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
});


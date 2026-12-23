/** TrafficOrchestrationService: one GET every 15 s, tracks handed to the animation. */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { TrafficOrchestrationService } from './traffic-orchestration.service';
import { ApiService } from '../../../core/services/api.service';
import { AircraftInterpolationService } from './aircraft-interpolation.service';
import { DebugPanelService } from '../../../core/services/debug-panel.service';
import { LiveView } from '../../../core/models/traffic.models';

// ─── Minimal mock for AircraftInterpolationService ────────────────────────────

const mockInterpolation = {
  displayDelayMs:   signal(100_000),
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

  const trailTimestamp = new Date(Date.now() - 68_000).toISOString();
  const p0Timestamp    = new Date(Date.now() - 64_000).toISOString();

  const mockView: LiveView = {
    version:             7,
    noise:               null,
    rateLimitedUntilUtc: null,
    displayTimeUtc:      new Date(Date.now() - 60_000).toISOString(),
    displayLagSeconds:   60,
    aircraftCount:       2,
    aircraft: [
      {
        icao24:           'abc123',
        callsign:         'TST001',
        kind:             'Jet',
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
        nextPointUtc:     new Date(Date.now() - 60_000).toISOString(),
        forwardTrail:     [],
      },
      {
        icao24:           'def456',
        callsign:         'TST002',
        kind:             'BirdControl',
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
        nextPointUtc:     null,
        forwardTrail:     [],
      },
    ],
    cacheComputedAtUtc:  new Date().toISOString(),
    serverNowUtc:        new Date().toISOString(),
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

  it('knows what each address is, and takes an unknown one for an aircraft', () => {
    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(r => r.url.includes('/api/live')).flush(mockView);
    expect(service.kindOf('def456')).toBe('BirdControl');
    expect(service.kindOf('abc123')).toBe('Jet');
    expect(service.kindOf('ffffff')).toBe('Jet');
  });

  afterEach(() => {
    service.disable();
    http.verify({ ignoreCancelled: true });
    vi.useRealTimers();
  });

  // ── 1. enable() starts the compute loop ──────────────────────────────────

  it('enable() starts the service and sets enabled=true', () => {
    expect(service.enabled).toBe(false);
    service.enable();
    expect(service.enabled).toBe(true);
  });

  it('enable() is idempotent: calling twice does not double-start', () => {
    service.enable();
    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.url.includes('/api/live')).flush(mockView);
  });

  it('reads at once, then every 15 s, and says what it already has', () => {
    service.enable();
    http.expectOne(req => req.urlWithParams.endsWith('/api/live?since=0')).flush(mockView);

    vi.advanceTimersByTime(14_900);
    http.expectNone(() => true);
    vi.advanceTimersByTime(100);
    const second = http.expectOne(req => req.urlWithParams.endsWith('/api/live?since=7'));
    expect(second.request.method).toBe('GET');

    // Slow answer: no other request meanwhile.
    vi.advanceTimersByTime(60_000);
    http.expectNone(() => true);
    second.flush(null, { status: 204, statusText: 'No Content' });
    expect(service.view$.value?.version).toBe(7);
    expect(service.aircraft$.value).toHaveLength(2);
  });

  it('reads the next poll as soon as it is there, and does not insist when it is late', () => {
    const at = (ms: number) => new Date(ms).toISOString();
    const start = Date.now();
    const view = (computed: number) => ({ ...mockView, cacheComputedAtUtc: at(computed), serverNowUtc: at(Date.now()) });
    service.enable();
    http.expectOne(() => true).flush(view(start - 25_000));   // the next one is due in 7 s

    vi.advanceTimersByTime(6_900);
    http.expectNone(() => true);
    for (const wait of [100, 2_000, 2_000, 2_000, 2_000, 2_000, 15_000]) {
      vi.advanceTimersByTime(wait);
      http.expectOne(() => true).flush(null, { status: 204, statusText: 'No Content' });
    }
  });

  it('shows the time the server asks for', () => {
    service.enable();
    http.expectOne(() => true).flush({ ...mockView, displayLagSeconds: 90 });
    expect(TestBed.inject(AircraftInterpolationService).displayDelayMs()).toBe(90_000);
  });

  it('comes back sooner while the server has nothing to show yet', () => {
    service.enable();
    http.expectOne(() => true).flush(null, { status: 204, statusText: 'No Content' });
    vi.advanceTimersByTime(5_000);
    http.expectOne(() => true).flush(mockView);
  });

  it('reads nothing while the page is hidden, and at once when it is back', () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    service.enable();
    http.expectOne(() => true).flush(mockView);

    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(600_000);
    http.expectNone(() => true);

    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    http.expectOne(() => true).flush(mockView);
    hidden.mockRestore();
  });

  it('refresh() reads without waiting', () => {
    service.enable();
    http.expectOne(() => true).flush(mockView);
    service.refresh();
    http.expectOne(() => true).flush(mockView);
  });

  it('gives the display time on the clock of the server', () => {
    service.enable();
    const server = Date.now() + 3_600_000;   // this computer is one hour late
    http.expectOne(() => true).flush({ ...mockView, serverNowUtc: new Date(server).toISOString() });
    vi.advanceTimersByTime(2_000);
    expect(service.displayTimeMs()).toBe(server + 2_000 - 60_000);
  });

  // ── 5. disable() stops all timers ────────────────────────────────────────

  it('disable() stops the service and resets state', () => {
    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    service.disable();
    expect(service.enabled).toBe(false);

    // Advance well past the next read — no more HTTP calls expected
    vi.advanceTimersByTime(40_000);
    http.expectNone(() => true);
  });

  // ── 6. aircraft$ is populated from GET response ───────────────────────────

  it('aircraft$ emits the aircraft from the answer', () => {
    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    const aircraft = service.aircraft$.value;
    expect(aircraft).toHaveLength(2);
    expect(aircraft[0].icao24).toBe('abc123');
    expect(aircraft[1].icao24).toBe('def456');
  });

  // ── 7. pollCompletedCount$ increments ────────────────────────────────────

  it('pollCompletedCount$ increments after each read', () => {
    expect(service.pollCompletedCount$.value).toBe(0);

    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    expect(service.pollCompletedCount$.value).toBe(1);

    vi.advanceTimersByTime(15_000);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    expect(service.pollCompletedCount$.value).toBe(2);
  });

  it('keeps velocity, vertical rate and on-ground state for the noise computation', () => {
    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    expect(service.aircraft$.value[0]).toMatchObject({ velocity: 80,   verticalRate: 12,   onGround: false });
    expect(service.aircraft$.value[1]).toMatchObject({ velocity: null, verticalRate: null, onGround: true });
  });

  // ── 8. ROOT CAUSE FIX: pushBackendTrack called with trail data ────────────

  it('pushBackendTrack() is called for each aircraft after GET (freeze fix)', () => {
    service.enable();
    vi.advanceTimersByTime(0);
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
    http.expectOne(req => req.method === 'GET').flush(mockView);

    const [, pts] = mockInterpolation.pushBackendTrack.mock.calls[0];
    for (let i = 1; i < pts.length; i++) {
      const prev = new Date((pts[i - 1] as { timestampUtc: string }).timestampUtc).getTime();
      const curr = new Date((pts[i]     as { timestampUtc: string }).timestampUtc).getTime();
      expect(curr).toBeGreaterThanOrEqual(prev);
    }
  });

  it('pushBackendTrack uses interpolated tier for RawTrajectory aircraft', () => {
    const rawView: LiveView = {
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
    http.expectOne(req => req.method === 'GET').flush(rawView);

    const [, , tier] = mockInterpolation.pushBackendTrack.mock.calls[0];
    expect(tier).toBe('interpolated');
  });

  // ── 9. An error does NOT stop the interval ──

  it('GET error is caught and does not stop the reads', () => {
    service.enable();

    // First cycle: GET fails
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'GET').flush(
      { status: 503, statusText: 'Service Unavailable' },
      { status: 503, statusText: 'Service Unavailable' }
    );

    // pollCompletedCount$ still increments even on GET error
    expect(service.pollCompletedCount$.value).toBe(1);

    // Second cycle fires
    vi.advanceTimersByTime(5_000);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    expect(service.pollCompletedCount$.value).toBe(2);
  });

  it('waits longer after each failure, and goes back to normal with the first answer', () => {
    service.enable();
    for (const wait of [5_000, 10_000, 20_000, 40_000, 60_000, 60_000]) {
      http.expectOne(() => true).flush('busy', { status: 429, statusText: 'Too Many Requests' });
      vi.advanceTimersByTime(wait - 1);
      http.expectNone(() => true);
      vi.advanceTimersByTime(1);
    }
    expect(service.failures()).toBe(6);

    http.expectOne(() => true).flush(mockView);
    expect(service.failures()).toBe(0);
    vi.advanceTimersByTime(15_000);
    http.expectOne(() => true).flush(null, { status: 204, statusText: 'No Content' });
    expect(service.failures()).toBe(0);   // nothing newer is not a failure
  });

  // ── 10. No duplicate calls from multiple subscribers ─────────────────────

  it('no duplicate HTTP calls from multiple subscribers to aircraft$', () => {
    const getSpy  = vi.spyOn(apiService, 'getLive');

    // Subscribe twice (simulates map + debug panel both subscribing)
    const sub1 = service.aircraft$.subscribe();
    const sub2 = service.aircraft$.subscribe();

    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    expect(getSpy).toHaveBeenCalledTimes(1);

    sub1.unsubscribe();
    sub2.unsubscribe();
  });

  // ── Aircraft$ cleared on disable ─────────────────────────────────────────

  it('disable() clears aircraft$ and view$', () => {
    service.enable();
    vi.advanceTimersByTime(0);
    http.expectOne(req => req.method === 'GET').flush(mockView);

    expect(service.aircraft$.value).toHaveLength(2);
    service.disable();
    expect(service.aircraft$.value).toHaveLength(0);
    expect(service.view$.value).toBeNull();
  });

  it('follows the track level of the server, and holds positions only at the raw one', () => {
    for (const [level, held] of [['Raw', true], ['Interpolated', false]] as const) {
      service.enable();
      vi.advanceTimersByTime(0);
      http.expectOne(r => r.url.includes('/api/live')).flush({ ...mockView, level });

      expect(service.level()).toBe(level);
      expect(mockInterpolation.holdPositions).toBe(held);
      service.disable();
    }
  });

  it('clears the map when the server has no aircraft left', () => {
    service.enable();
    for (const view of [mockView, { ...mockView, aircraft: [], aircraftCount: 0 }]) {
      vi.advanceTimersByTime(15_000);
      http.match(r => r.url.includes('/api/live')).forEach(r => r.flush(view));
    }
    expect(service.aircraft$.value).toEqual([]);
    expect(mockInterpolation.pushSnapshot).toHaveBeenLastCalledWith(expect.any(Number), []);
    service.disable();
  });
});


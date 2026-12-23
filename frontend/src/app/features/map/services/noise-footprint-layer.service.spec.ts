/**
 * Unit tests for the NoiseFootprintLayerService footprint toggle feature.
 *
 * Tests verify:
 *   1. footprintEnabled defaults to false
 *   2. setFootprintEnabled(true) sets the signal
 *   3. setFootprintEnabled(false) hides layers immediately (hideLayersImmediately called)
 *   4. toggleFootprint() flips the state
 *   5. select() does NOT fetch when footprintEnabled = false
 *   6. select() DOES fetch when footprintEnabled = true
 *   7. update() is a no-op when footprintEnabled = false
 *   8. deselect() resets footprintEnabled to false
 *   9. removeAircraft() resets footprintEnabled to false for selected aircraft
 *  10. select() with cached profile re-renders immediately when enabled
 *
 * Approach: directly test the public API of NoiseFootprintLayerService.
 * We spy on ApiService.getFootprintProfile to verify fetch calls.
 * We do NOT test Leaflet DOM rendering (requires a real browser).
 *
 * Runner: vitest (no Angular TestBed / no initTestEnvironment needed).
 */
import '@angular/compiler';

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createEnvironmentInjector, EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';
import { of, throwError, NEVER } from 'rxjs';

// ── Leaflet mock ──────────────────────────────────────────────────────────────
// Must be defined before any import that transitively loads Leaflet.
vi.mock('leaflet', () => {
  const paneEl = { style: { zIndex: '', pointerEvents: '' } };
  const shapeStub = () => ({
    addTo:      vi.fn().mockReturnThis(),
    remove:     vi.fn(),
    setLatLngs: vi.fn(),
    setLatLng:  vi.fn(),
  });
  const mapStub = () => ({
    getPane:    vi.fn().mockReturnValue(null),
    createPane: vi.fn().mockReturnValue(paneEl),
    addLayer:   vi.fn(),
  });
  const svgRendererStub = {
    addTo: vi.fn(),
  };
  return {
    default:  {},
    svg:      vi.fn().mockReturnValue(svgRendererStub),
    polygon:  vi.fn().mockImplementation(shapeStub),
    polyline: vi.fn().mockImplementation(shapeStub),
    marker:   vi.fn().mockImplementation(shapeStub),
    divIcon:  vi.fn(),
    _mapStub:  mapStub,           // exported so tests can create map stubs
  };
});

import { NoiseFootprintLayerService, footprintReach, formatReach } from './noise-footprint-layer.service';
import { ApiService } from '../../../core/services/api.service';
import { FootprintProfileDto } from '../../../core/models/footprint.models';
import { FootprintDebugService } from '../../../core/services/footprint-debug.service';
import * as LMock from 'leaflet';

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Minimal stub for a Leaflet Map — enough to satisfy attach(). */
function makeMapStub(): any {
  const paneEl = { style: { zIndex: '', pointerEvents: '' } };
  return {
    getPane:    (_name: string) => null,
    createPane: (_name: string) => paneEl,
    addLayer:   vi.fn(),
  };
}

/** A minimal valid FootprintProfileDto. */
function makeProfileDto(cacheKey = 'key-abc'): FootprintProfileDto {
  const azCount = 4;
  const radii   = Array.from({ length: azCount }, () => 100.0);
  return {
    azimuthStepDeg:      90.0,
    thresholdsDb:        [40, 50, 60, 70],
    radiiMetersByThresh: [radii, radii.map(r => r * 0.8), radii.map(r => r * 0.6), radii.map(r => r * 0.4)],
    profileAltitudeFt:   3000,
    computedAtUtc:       new Date().toISOString(),
    cacheKey,
  };
}

// ── Test suite ────────────────────────────────────────────────────────────────

describe('NoiseFootprintLayerService – footprint toggle', () => {
  let injector:  EnvironmentInjector;
  let svc:       NoiseFootprintLayerService;
  let apiSpy:    { getFootprintProfile: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    apiSpy = { getFootprintProfile: vi.fn().mockReturnValue(NEVER) };

    injector = createEnvironmentInjector(
      [
        { provide: ApiService, useValue: apiSpy },
        { provide: HttpClient, useValue: {} },
        FootprintDebugService,
        NoiseFootprintLayerService,
      ],
      TestBed.inject(EnvironmentInjector),
    );

    svc = injector.get(NoiseFootprintLayerService);
    svc.attach(makeMapStub());
  });

  // ── 1. Default state ───────────────────────────────────────────────────────

  it('defaults footprintEnabled to false', () => {
    expect(svc.footprintEnabled()).toBe(false);
  });

  // ── 2. setFootprintEnabled(true) ──────────────────────────────────────────

  it('setFootprintEnabled(true) sets the signal to true', () => {
    svc.setFootprintEnabled(true);
    expect(svc.footprintEnabled()).toBe(true);
  });

  // ── 3. setFootprintEnabled(false) hides layers ────────────────────────────

  it('setFootprintEnabled(false) resets to false', () => {
    svc.setFootprintEnabled(true);
    svc.setFootprintEnabled(false);
    expect(svc.footprintEnabled()).toBe(false);
  });

  // ── 4. toggleFootprint() flips the state ──────────────────────────────────

  it('toggleFootprint() flips true → false → true', () => {
    expect(svc.footprintEnabled()).toBe(false);
    svc.toggleFootprint();
    expect(svc.footprintEnabled()).toBe(true);
    svc.toggleFootprint();
    expect(svc.footprintEnabled()).toBe(false);
  });

  // ── 5. select() does NOT fetch when disabled ──────────────────────────────

  it('select() does NOT call getFootprintProfile when footprintEnabled=false', () => {
    // default = false
    svc.select('abc123', 50.0, 4.0, 90, 3000);
    expect(apiSpy.getFootprintProfile).not.toHaveBeenCalled();
  });

  // ── 6. select() fetches when enabled ──────────────────────────────────────

  it('select() calls getFootprintProfile when footprintEnabled=true', () => {
    svc.setFootprintEnabled(true);
    svc.select('abc123', 50.0, 4.0, 90, 3000);
    expect(apiSpy.getFootprintProfile).toHaveBeenCalledOnce();
    expect(apiSpy.getFootprintProfile).toHaveBeenCalledWith('abc123', 3000);
  });

  // ── 7. update() is no-op when disabled ────────────────────────────────────

  it('update() does not attempt to render when footprintEnabled=false', () => {
    // We need a selected aircraft with a cached profile first.
    // Enable, select (returns NEVER so no profile), then disable, then update.
    svc.setFootprintEnabled(true);
    svc.select('abc123', 50.0, 4.0, 90, 3000);
    svc.setFootprintEnabled(false);

    // Should not throw and should not call api again
    expect(() => svc.update(50.1, 4.1, 90, 3100)).not.toThrow();
    // api called exactly once (from select), not again from update
    expect(apiSpy.getFootprintProfile).toHaveBeenCalledOnce();
  });

  // ── 8. deselect() resets footprintEnabled ─────────────────────────────────

  it('deselect() resets footprintEnabled to false', () => {
    svc.setFootprintEnabled(true);
    expect(svc.footprintEnabled()).toBe(true);
    svc.deselect();
    expect(svc.footprintEnabled()).toBe(false);
  });

  // ── 9. removeAircraft() resets footprintEnabled for selected aircraft ──────

  it('removeAircraft(selectedIcao) resets footprintEnabled to false', () => {
    svc.setFootprintEnabled(true);
    svc.select('abc123', 50.0, 4.0, 90, 3000);
    expect(svc.footprintEnabled()).toBe(true);

    svc.removeAircraft('abc123');
    expect(svc.footprintEnabled()).toBe(false);
  });

  it('removeAircraft(otherIcao) does NOT change footprintEnabled', () => {
    svc.setFootprintEnabled(true);
    svc.select('abc123', 50.0, 4.0, 90, 3000);

    svc.removeAircraft('other456');
    expect(svc.footprintEnabled()).toBe(true);   // different aircraft → unchanged
  });

  // ── 10. select() with profile in cache re-renders immediately ─────────────

  it('select() with cache hit re-enables rendering without fetching again', () => {
    // Simulate a successful fetch that populates the cache
    const dto = makeProfileDto('key-test');
    apiSpy.getFootprintProfile.mockReturnValueOnce(of(dto));

    // First select: fetches and caches
    svc.setFootprintEnabled(true);
    svc.select('abc123', 50.0, 4.0, 90, 3000);
    expect(apiSpy.getFootprintProfile).toHaveBeenCalledOnce();

    // Deselect (resets enabled=false)
    svc.deselect();
    expect(svc.footprintEnabled()).toBe(false);

    // Re-enable and select same aircraft + same altitude bucket → no new fetch
    svc.setFootprintEnabled(true);
    apiSpy.getFootprintProfile.mockReturnValue(NEVER);   // would block if called
    svc.select('abc123', 50.0, 4.0, 90, 3200);  // within 300 ft of 3000 (same bucket)

    // Profile was cached → should NOT have fetched a second time
    expect(apiSpy.getFootprintProfile).toHaveBeenCalledOnce();
  });

  it('update() at the same altitude does not refetch when the profile height differs', () => {
    // The profile is computed at a height above ground: 2400 ft for 3000 ft reported.
    apiSpy.getFootprintProfile.mockReturnValue(of({ ...makeProfileDto('key-agl'), profileAltitudeFt: 2400 }));
    svc.setFootprintEnabled(true);
    svc.select('abc123', 50.0, 4.0, 90, 3000);

    svc.update(50.01, 4.01, 90, 3000);
    expect(apiSpy.getFootprintProfile).toHaveBeenCalledOnce();

    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
    svc.update(50.02, 4.02, 90, 3300);
    expect(apiSpy.getFootprintProfile).toHaveBeenCalledTimes(2);
    later.mockRestore();
  });

  it('update() asks once, not at every frame, while the answer is on its way', () => {
    apiSpy.getFootprintProfile.mockReturnValueOnce(of(makeProfileDto('key-1')));
    svc.setFootprintEnabled(true);
    svc.select('abc123', 50.0, 4.0, 90, 3000);

    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
    for (let frame = 0; frame < 50; frame++) svc.update(50.02, 4.02, 90, 3300 + frame);
    later.mockRestore();
    expect(apiSpy.getFootprintProfile).toHaveBeenCalledTimes(2);
  });

  it('update() asks again after a failure, but not at every frame', () => {
    apiSpy.getFootprintProfile
      .mockReturnValueOnce(throwError(() => new Error('422')))
      .mockReturnValueOnce(of(makeProfileDto('key-retry')));
    svc.setFootprintEnabled(true);
    svc.select('abc123', 50.0, 4.0, 90, 3000);
    svc.update(50.0, 4.0, 90, 3000);
    expect(apiSpy.getFootprintProfile).toHaveBeenCalledOnce();

    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
    for (let frame = 0; frame < 5; frame++) svc.update(50.0, 4.0, 90, 3000);
    later.mockRestore();
    expect(apiSpy.getFootprintProfile).toHaveBeenCalledTimes(2);
    expect(injector.get(FootprintDebugService).state().requestState).toBe('success');
  });

  // ── 11. Switching aircraft resets toggle to OFF ────────────────────────────

  it('selecting a different aircraft resets footprintEnabled to OFF', () => {
    svc.setFootprintEnabled(true);
    svc.select('abc123', 50.0, 4.0, 90, 3000);
    expect(svc.footprintEnabled()).toBe(true);

    // Select a different aircraft — triggers internal deselect()
    svc.select('xyz789', 50.1, 4.1, 180, 4000);
    expect(svc.footprintEnabled()).toBe(false);
  });

  // ── 12. fetch cancelled when disabled mid-flight ──────────────────────────

  it('setFootprintEnabled(false) cancels in-flight fetch', () => {
    // Return NEVER so the subscription is pending
    const sub = { unsubscribe: vi.fn() };
    apiSpy.getFootprintProfile.mockReturnValue({ pipe: () => ({ subscribe: (fn: any) => sub }) });

    svc.setFootprintEnabled(true);
    svc.select('abc123', 50.0, 4.0, 90, 3000);

    // Subscription is now "in-flight"
    expect(apiSpy.getFootprintProfile).toHaveBeenCalledOnce();

    // Disable — should cancel the pending fetch
    svc.setFootprintEnabled(false);
    expect(sub.unsubscribe).toHaveBeenCalled();
  });

  // ── 13. FootprintDebugService integration ─────────────────────────────────

  it('FootprintDebugService is injected and state defaults are correct', () => {
    const dbg = injector.get(FootprintDebugService);
    expect(dbg.state().footprintToggleEnabled).toBe(false);
    expect(dbg.state().overlayVisible).toBe(false);
    expect(dbg.state().requestState).toBe('idle');
    expect(dbg.state().selectedIcao24).toBeNull();
  });

  it('select() updates FootprintDebugService selectedIcao24', () => {
    const dbg = injector.get(FootprintDebugService);
    svc.select('abc123', 50.0, 4.0, 90, 3000);
    expect(dbg.state().selectedIcao24).toBe('abc123');
  });

  it('select() when enabled updates requestState to loading', () => {
    const dbg = injector.get(FootprintDebugService);
    svc.setFootprintEnabled(true);
    svc.select('abc123', 50.0, 4.0, 90, 3000);
    expect(dbg.state().requestState).toBe('loading');
  });

  it('select() when enabled sets lastRequestUrl with /api/traffic/ path', () => {
    const dbg = injector.get(FootprintDebugService);
    svc.setFootprintEnabled(true);
    svc.select('abc123', 50.0, 4.0, 90, 3000);
    expect(dbg.state().lastRequestUrl).toContain('/api/traffic/abc123/footprint-profile');
  });

  it('successful fetch updates requestState to success and cacheHitRatePct', () => {
    const dto = makeProfileDto('key-success');
    apiSpy.getFootprintProfile.mockReturnValueOnce(of(dto));

    const dbg = injector.get(FootprintDebugService);
    svc.setFootprintEnabled(true);
    svc.select('abc123', 50.0, 4.0, 90, 3000);

    expect(dbg.state().requestState).toBe('success');
    expect(dbg.state().requestsSuccess).toBe(1);
    expect(dbg.state().requestsTotal).toBe(1);
    expect(dbg.state().cacheEntriesCount).toBeGreaterThanOrEqual(1);
  });

  it('deselect() clears selectedIcao24 in FootprintDebugService', () => {
    const dbg = injector.get(FootprintDebugService);
    svc.select('abc123', 50.0, 4.0, 90, 3000);
    svc.deselect();
    expect(dbg.state().selectedIcao24).toBeNull();
    expect(dbg.state().footprintToggleEnabled).toBe(false);
  });
});

describe('Reach of the footprint', () => {
  // Azimuths 0 (nose), 90, 180 (tail), 270.
  const profile = (r40: number[], r50: number[]): FootprintProfileDto =>
    ({ ...makeProfileDto(), radiiMetersByThresh: [r40, r50, [10, 10, 10, 10], [10, 10, 10, 10]] });

  it('is the one of 50 dB, from the nose and from the tail', () => {
    expect(footprintReach(profile([2900, 3600, 4500, 3600], [1589, 1971, 2443, 1971])))
      .toEqual({ thresholdDb: 50, ahead_m: 1589, behind_m: 2443 });
  });

  it('falls back to 40 dB for a quiet aircraft, then to nothing', () => {
    expect(footprintReach(profile([400, 500, 600, 500], [10, 30, 90, 30]))?.thresholdDb).toBe(40);
    expect(footprintReach(profile([10, 10, 10, 10], [10, 10, 10, 10]))).toBeNull();
  });

  it('is written in metres, then in kilometres', () => {
    expect([formatReach(320), formatReach(949), formatReach(960), formatReach(2443)]).toEqual(['300 m', '950 m', '1.0 km', '2.4 km']);
  });

  it('is drawn at both ends of the axis, and removed with the footprint', () => {
    const api = { getFootprintProfile: vi.fn().mockReturnValue(of(profile([2900, 3600, 4500, 3600], [1000, 1500, 2000, 1500]))) };
    const svc = createEnvironmentInjector(
      [{ provide: ApiService, useValue: api }, { provide: HttpClient, useValue: {} }, FootprintDebugService, NoiseFootprintLayerService],
      TestBed.inject(EnvironmentInjector),
    ).get(NoiseFootprintLayerService);
    const marker = vi.mocked(LMock.marker);
    marker.mockClear();
    svc.attach(makeMapStub());
    svc.setFootprintEnabled(true);
    svc.select('abc123', 50, 4, 0, 1600);   // heading north

    const [ahead, behind] = marker.mock.results.map(m => m.value);
    expect(ahead.setLatLng.mock.lastCall[0][0]).toBeCloseTo(50 + 1000 / 111195, 5);
    expect(behind.setLatLng.mock.lastCall[0][0]).toBeCloseTo(50 - 2000 / 111195, 5);
    expect(ahead.setLatLng.mock.lastCall[0][1]).toBeCloseTo(4, 9);

    svc.setFootprintEnabled(false);
    expect(ahead.remove).toHaveBeenCalled();
    expect(behind.remove).toHaveBeenCalled();
  });
});

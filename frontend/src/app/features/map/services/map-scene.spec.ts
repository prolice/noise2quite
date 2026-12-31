import { TestBed } from '@angular/core/testing';
import * as L from 'leaflet';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AirportService } from '../../../core/services/airport.service';
import { AircraftInterpolationService, InterpolatedAircraft } from './aircraft-interpolation.service';
import { MapFrame, MapSceneService } from './map-scene.service';
import { NOISE_COLOURS, noiseCategory } from './noise-level';
import { ReplayService } from './replay.service';
import { TrackHistoryService } from './track-history.service';
import { TrafficOrchestrationService } from './traffic-orchestration.service';
import { TrailLayer } from './trail-layer';

const plane = (icao24: string, more: Partial<InterpolatedAircraft> = {}) =>
  ({ icao24, lat: 50.4, lon: 4.4, onGround: false, ...more }) as InterpolatedAircraft;

describe('what the map shows', () => {
  let scene: MapSceneService, frames: MapFrame[], next: FrameRequestCallback | null;
  const live   = [plane('live1'), plane('live2', { onGround: true })], past = [plane('past')];
  const inter  = { getBestVisibleStates: vi.fn(() => live), recordTrailPoint: vi.fn(), getTrailPoints: vi.fn(() => ['live trail']) };
  const replay = { frame: vi.fn(() => past), trail: () => ['past trail'], now: () => 1000,
                   flightOf: (id: string) => id === 'past' ? { startUtc: 900, traffic: 'WideBody' } : undefined };
  const image  = () => { const run = next!; next = null; run(0); };

  beforeEach(() => {
    vi.clearAllMocks();
    next = null;
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { next = f; return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => { next = null; });
    TestBed.configureTestingModule({ providers: [MapSceneService,
      { provide: AircraftInterpolationService, useValue: inter }, { provide: ReplayService, useValue: replay },
      { provide: TrackHistoryService, useValue: { timezone: () => 'Europe/Paris', weatherAt: () => 777 } },
      { provide: TrafficOrchestrationService, useValue: { kindOf: () => 'Jet', displayTimeMs: () => 5_000_000 } },
      { provide: AirportService, useValue: { active: () => ({ timezone: 'Europe/Brussels' }) } }] });
    scene  = TestBed.inject(MapSceneService);
    frames = [];
    scene.onFrame(f => frames.push(f));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('has no aircraft while whole days are shown, and keeps their time', () => {
    scene.mode.set('tracks');
    scene.start(); image();
    expect(frames.at(-1)!.states).toEqual([]);
    expect(inter.recordTrailPoint).not.toHaveBeenCalled();
    expect(scene.moment()).toEqual({ utc: 777, timezone: 'Europe/Paris' });
  });

  it('comes from the live tracks, or from the record in a replay', () => {
    scene.start();
    image();
    expect(frames[0]).toMatchObject({ replayed: false, states: live });
    expect(scene.airborne).toBe(1);
    expect(scene.moment()).toEqual({ utc: 5000, timezone: 'Europe/Brussels' });
    expect([scene.kindOf('past'), scene.flightStart('past'), scene.trail(live[0], 0)]).toEqual(['Jet', null, ['live trail']]);

    scene.mode.set('replay');
    image();
    expect(frames[1]).toMatchObject({ replayed: true, states: past });
    expect(scene.moment()).toEqual({ utc: 1000, timezone: 'Europe/Paris' });
    expect([scene.kindOf('past'), scene.flightStart('past'), scene.trail(past[0], 0)]).toEqual(['WideBody', 900, ['past trail']]);
  });

  it('gives the same aircraft to everyone who draws, from a single loop', () => {
    const other: MapFrame[] = [];
    const leave = scene.onFrame(f => other.push(f));
    scene.start();
    scene.start();
    image();
    expect(other[0].states).toBe(frames[0].states);
    expect(inter.getBestVisibleStates).toHaveBeenCalledTimes(1);
    leave();
    image();
    expect([frames.length, other.length]).toEqual([2, 1]);
  });

  it('stops when asked, even while an image is drawn, and with the map', () => {
    const leave = scene.onFrame(() => scene.stop());
    scene.start();
    image();
    expect(next).toBeNull();
    leave();
    scene.start();
    expect(next).not.toBeNull();
    TestBed.resetTestingModule();
    expect(next).toBeNull();
  });

  it('records the live trail of what flies, only when it moved or some time passed', () => {
    let ms = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => ms);
    scene.start();
    image();
    ms += 16; image();                                  // too soon, same place
    expect(inter.recordTrailPoint).toHaveBeenCalledTimes(1);
    inter.getBestVisibleStates.mockReturnValueOnce([plane('live1', { lat: 50.401 })]);
    ms += 16; image();                                  // 110 m further
    expect(inter.recordTrailPoint).toHaveBeenCalledTimes(2);
    ms += 600; image();
    expect(inter.recordTrailPoint).toHaveBeenCalledTimes(3);
    expect(inter.recordTrailPoint.mock.calls.every(c => (c as unknown[])[0] === 'live1')).toBe(true);
    vi.restoreAllMocks();
  });

  it('follows the selected aircraft in detail only for the debug panel', () => {
    scene.selected.set('live1');
    scene.start();
    image();
    expect(inter.getBestVisibleStates).toHaveBeenLastCalledWith(expect.any(Number), null);
    scene.traced.set(true);
    image();
    expect(inter.getBestVisibleStates).toHaveBeenLastCalledWith(expect.any(Number), 'live1');
  });
});

describe('trails', () => {
  const points = (n: number) => Array.from({ length: n }, (_, i) => ({ lat: 50, lon: 4 + i / 100, recordedAtMs: i }));

  it('are one line without holes up to the aircraft, kept from one image to the next', () => {
    const layer = L.layerGroup(), trails = new TrailLayer(layer);
    for (const n of [2, 5, 40]) {
      trails.update([plane('a')], () => points(n));
      const lines = layer.getLayers() as L.Polyline[], ends = lines.map(l => l.getLatLngs() as L.LatLng[]);
      expect(lines).toHaveLength(16);
      expect(ends[15].at(-1)!.lng).toBeCloseTo(4 + (n - 1) / 100, 9);
      expect(lines[15].options.opacity).toBeGreaterThan(lines[0].options.opacity!);
      if (n === 40) for (let i = 1; i < 16; i++) expect(ends[i][0].lng).toBe(ends[i - 1].at(-1)!.lng);
    }
  });

  it('go away with the aircraft, on the ground, or all at once', () => {
    const layer = L.layerGroup(), trails = new TrailLayer(layer);
    trails.update([plane('a'), plane('b')], () => points(5));
    trails.update([plane('a'), plane('b', { onGround: true })], () => points(5));
    expect(layer.getLayers()).toHaveLength(16);
    trails.clear();
    expect(layer.getLayers()).toHaveLength(0);
  });
});

describe('level colours', () => {
  it('change at 45, 60 and 75 dB(A)', () => {
    expect([44, 45, 59, 60, 74, 75].map(noiseCategory)).toEqual(['quiet', 'moderate', 'moderate', 'loud', 'loud', 'intense']);
    expect(NOISE_COLOURS.intense).toBe('#dc2626');
  });
});

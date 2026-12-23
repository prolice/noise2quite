import { TestBed } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';
import { AircraftInterpolationService, heldPositionAt, motionAt } from './aircraft-interpolation.service';

describe('heldPositionAt', () => {
  const points = [
    { wallMs: 0,     lat: 50, lon: 4 },
    { wallMs: 4_000, lat: 51, lon: 5 },
  ];

  it('keeps a raw position until the next one', () => {
    expect(heldPositionAt(points, 3_999)).toEqual({ lat: 50, lon: 4 });
    expect(heldPositionAt(points, 4_000)).toEqual({ lat: 51, lon: 5 });
  });

  it('has nothing before the first position', () => {
    expect(heldPositionAt(points, -1)).toBeNull();
  });
});

describe('motionAt', () => {
  const points = [
    { wallMs: 0,     lat: 50,    lon: 4, altM: 100, speedMs: 5, verticalRateMs: 0, headingDeg: 70 },
    { wallMs: 4_000, lat: 50.003, lon: 4, altM: 140 },
  ];

  it('derives altitude, speed and vertical rate from the track', () => {
    const m = motionAt(points, 1_000, false);
    expect(m.altM).toBeCloseTo(110);
    expect(m.verticalRateMs).toBeCloseTo(10);
    expect(m.speedMs).toBeCloseTo(83.4, 0);
  });

  it('keeps the received values of a held sample', () => {
    expect(motionAt(points, 3_999, true)).toMatchObject({ altM: 100, speedMs: 5, verticalRateMs: 0, headingDeg: 70 });
  });
});

describe('aircraft announced by the server', () => {
  it('appears when its first position is due, after a single read', () => {
    const service = TestBed.inject(AircraftInterpolationService);
    const now     = Date.now();
    const at = (s: number) => ({
      timestampUtc: new Date(now + s * 1000).toISOString(), lat: 50.45 + s * 0.0007, lon: 4.43,
      altM: 600, headingDeg: null, quality: 'Good' as const, tier: 'SmoothedInterpolated' as const,
    });
    service.pushBackendTrack('abc001', [at(-40), at(-20), at(0)], 'smoothInterpolated', 'Good', now);
    service.pushSnapshot(now, [{
      icao24: 'abc001', callsign: null, originCountry: null, latitude: 50.42, longitude: 4.43,
      baroAltitude: 600, velocity: 78, verticalRate: 0, trueTrack: 0, onGround: false,
    }]);

    expect(service.getBestVisibleStates(now + 50_000)).toHaveLength(0);
    expect(service.getBestVisibleStates(now + 70_000)).toHaveLength(1);
    expect(service.getBestVisibleStates(now + 110_000)).toHaveLength(0);
  });
});

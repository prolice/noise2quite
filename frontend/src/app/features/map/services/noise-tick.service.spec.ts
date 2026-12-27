import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NoiseTimeline } from '../../../core/models/traffic.models';
import { NoiseTickService, noiseAt, onlyAircraft } from './noise-tick.service';
import { TrafficOrchestrationService } from './traffic-orchestration.service';

const start = Date.parse('2026-01-01T12:00:00Z');
const noise: NoiseTimeline = {
  startUtc: '2026-01-01T12:00:00Z',
  known: [true, true, true, false],
  points: [
    { pointId: 'p1', total_dB: [null, 60, 63, null], aircraft: [
      { icao24: 'aaa', callsign: 'A1', first: 1, lp_dB: [60, 60],  distance_m: [900, 800] },
      { icao24: 'bbb', callsign: null, first: 2, lp_dB: [60],      distance_m: [700] },
    ] },
    { pointId: 'p2', total_dB: [], aircraft: [] },
  ],
};

describe('noiseAt', () => {
  it('gives the level and the aircraft of the second shown', () => {
    expect(noiseAt(noise, start + 1_999).get('p1')).toMatchObject({ lpTotal_dB: 60, aircraftCount: 1, hasData: true });
    const both = noiseAt(noise, start + 2_000).get('p1')!;
    expect(both.lpTotal_dB).toBe(63);
    expect(both.contributions).toEqual([
      { icao24: 'aaa', callsign: 'A1', lp_dB: 60, distance_m: 800 },
      { icao24: 'bbb', callsign: null, lp_dB: 60, distance_m: 700 },
    ]);
  });

  it('has every point, without data when nothing is heard or known', () => {
    for (const s of [-5, 0, 3, 60]) {
      const at = noiseAt(noise, start + s * 1000);
      expect([...at.keys()]).toEqual(['p1', 'p2']);
      expect([...at.values()].every(i => !i.hasData && i.aircraftCount === 0)).toBe(true);
    }
  });
});

describe('NoiseTickService', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(start); });
  afterEach(() => vi.useRealTimers());

  it('follows the display time, and forgets the level when the data stops', () => {
    const view$ = new BehaviorSubject<{ noise: NoiseTimeline } | null>({ noise });
    TestBed.configureTestingModule({ providers: [NoiseTickService,
      { provide: TrafficOrchestrationService, useValue: { view$, displayTimeMs: () => Date.now() } }] });
    const service = TestBed.inject(NoiseTickService);

    service.start();
    vi.advanceTimersByTime(0);
    expect(service.getLatest('p1')?.hasData).toBe(false);
    vi.advanceTimersByTime(2_000);
    expect(service.getLatest('p1')?.lpTotal_dB).toBe(63);

    view$.next(null);
    vi.advanceTimersByTime(1_000);
    expect(service.getLatest('p1')).toMatchObject({ hasData: false, lpTotal_dB: 0 });
    service.stop();
  });
});

describe('the noise of some aircraft only', () => {
  const item = (contributions: { icao24: string; lp_dB: number }[]) => new Map([['p1', {
    pointId: 'p1', lpTotal_dB: 10 * Math.log10(contributions.reduce((sum, c) => sum + 10 ** (c.lp_dB / 10), 0)), aircraftCount: contributions.length,
    capturedAtUtc: '2026-12-26T10:00:00.000Z', hasData: true, contributions: contributions.map(c => ({ ...c, callsign: null, distance_m: 1000 })),
  }]]);

  it('is the sum of what the kept ones add', () => {
    const kept = onlyAircraft(item([{ icao24: 'a', lp_dB: 60 }, { icao24: 'b', lp_dB: 60 }, { icao24: 'c', lp_dB: 70 }]), id => id !== 'c').get('p1')!;
    expect(kept.lpTotal_dB).toBeCloseTo(63.01, 2);
    expect(kept.aircraftCount).toBe(2);
    expect(kept.contributions!.map(c => c.icao24)).toEqual(['a', 'b']);
  });

  it('is no level where none of them is heard', () => {
    expect(onlyAircraft(item([{ icao24: 'c', lp_dB: 70 }]), id => id !== 'c').get('p1')).toMatchObject({ hasData: false, aircraftCount: 0 });
  });

  it('is unchanged when all of them are kept', () => {
    const all = item([{ icao24: 'a', lp_dB: 60 }]);
    expect(onlyAircraft(all, () => true).get('p1')).toBe(all.get('p1'));
  });
});

import { describe, expect, it } from 'vitest';
import { bandPath, bytes, compass, feedState, fieldOf, inside, lasting, localStamp, veils, levelAxis, linePath, rampStep, shareStep, short, ticks } from './measure-figures';

describe('measured levels: figures', () => {
  it('says whether levels still arrive', () => {
    expect(feedState(null, 1000)).toBe('none');
    expect(feedState(1000, 1000 + 60)).toBe('live');
    expect(feedState(1000, 1000 + 20 * 60)).toBe('late');
    expect(feedState(1000, 1000 + 3 * 3600)).toBe('stopped');
    expect(feedState(1000, 1000 + 3 * 3600, false)).toBe('over');   // outside a campaign silence is expected
  });

  it('writes durations, sizes and large counts shortly', () => {
    expect(lasting(12)).toBe('12 s');
    expect(lasting(250)).toBe('4 min');
    expect(lasting(3 * 3600 + 5 * 60)).toBe('3 h 05');
    expect(lasting(2 * 86400 + 4 * 3600)).toBe('2 d 4 h');
    expect(bytes(900)).toBe('900 B');
    expect(bytes(3_500_000)).toBe('3.3 MB');
    expect(short(1_468_800)).toBe('1.47 M');
    expect(short(117_300)).toBe('117 k');
  });

  it('keeps the steps of the ramps within their bounds', () => {
    expect(rampStep(20)).toBe(0);
    expect(rampStep(45)).toBe(1);
    expect(rampStep(110)).toBe(5);
    expect([0, 0.2, 0.5, 0.95, 1].map(shareStep)).toEqual([0, 1, 2, 3, 4]);
  });

  it('bounds a level axis with whole tens, 30 dB apart at least', () => {
    expect(levelAxis([41.2, null, 77.9])).toEqual([40, 80]);
    expect(levelAxis([52, 55])).toEqual([50, 80]);
    expect(levelAxis([null])).toEqual([30, 90]);
    expect(ticks([40, 80])).toEqual([40, 50, 60, 70, 80]);
  });

  it('cuts a line where nothing was received', () => {
    const path = linePath([40, 50, null, 60], [40, 60]);
    expect(path.match(/M/g)).toHaveLength(2);
    expect(path.startsWith('M0.0 100.0L333.3 50.0')).toBe(true);
    expect(bandPath([40, 40, null, 40], [50, 50, null, 50], [40, 60]).match(/Z/g)).toHaveLength(2);
  });

  it('lays the meters along the runway and moves apart those that would overlap', () => {
    const points = [
      { id: 'VNT101', name: 'a', lat: 50.4479, lon: 4.4158 }, { id: 'VNT102', name: 'b', lat: 50.4481, lon: 4.4160 },
      { id: 'VNT118', name: 'c', lat: 50.4960, lon: 4.5590 },
    ];
    const field = fieldOf([101, 102, 118, 121], points, [[50.455719, 4.438592], [50.467125, 4.477807]]);
    expect(field.places.map(p => p.id)).toEqual([101, 102, 118]);          // 121 has no virtual station
    const [r0, r1] = [field.runway!.slice(0, 2), field.runway!.slice(2)];
    expect(Math.abs(r0[1] - r1[1])).toBeLessThan(0.2);                     // the runway lies flat
    expect(r1[0]).toBeGreaterThan(r0[0]);
    const [a, b] = field.places;
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(37.9);
    expect(Math.hypot(a.ax - b.ax, a.ay - b.ay)).toBeLessThan(5);          // where they really stand is kept
    expect(field.north).toBeGreaterThan(20);
    expect(field.north).toBeLessThan(30);
  });

  it('counts and veils what falls outside the campaigns', () => {
    const ranges: [number, number][] = [[100, 200], [400, 500]];
    expect(inside(ranges, 150, 450)).toBe(100);
    expect(inside(ranges, 200, 400)).toBe(0);
    expect(veils(ranges, 0, 1000)).toEqual([{ from: 0, width: 10 }, { from: 20, width: 20 }, { from: 50, width: 50 }]);
    expect(veils([[0, 1000]], 0, 1000)).toEqual([]);
  });

  it('writes a time as a date-time field of the airport holds it', () => {
    expect(localStamp(Date.UTC(2026, 11, 26, 23, 0) / 1000, 'Europe/Brussels')).toBe('2026-12-27T00:00');
    expect(localStamp(Date.UTC(2026, 6, 1, 9, 5) / 1000, 'Europe/Brussels')).toBe('2026-07-01T11:05');
  });

  it('names the wind', () => {
    expect(compass(0)).toBe('N');
    expect(compass(225)).toBe('SW');
    expect(compass(350)).toBe('N');
  });
});

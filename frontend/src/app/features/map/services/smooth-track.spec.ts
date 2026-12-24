import { describe, expect, it } from 'vitest';
import { HistoryPoint, HistoryTrack } from '../../../core/models/history.models';
import { smoothTrack } from './smooth-track';

const M = 111_195, COS = Math.cos(50 * Math.PI / 180), KT = 0.514444;
const flight = (points: HistoryPoint[], extra: Partial<HistoryTrack> = {}): HistoryTrack => ({
  id: 'a', icao24: 'a', callsign: null, aircraftType: null, registration: null, traffic: 'NarrowBody', kind: 'Overflight',
  startUtc: 0, endUtc: 1000, minHeightM: 0, before: [], after: [], points, ...extra,
});
/** Metres east and north of 50°N 4°E. */
const point = (s: number, x: number, y: number, trackDeg: number | null, m = 1000): HistoryPoint =>
  [s, 50 + y / M, 4 + x / M / COS, 3281, null, trackDeg === null ? null : 100 / KT, trackDeg, 0, m];
const metres = (p: HistoryPoint) => [(p[2] - 4) * M * COS, (p[1] - 50) * M];
const zigzag = (i: number) => 60 * (i % 2 ? 1 : -1);

describe('a smoothed track', () => {
  const noisy = flight(Array.from({ length: 60 }, (_, i) => point(i * 4, i * 400, zigzag(i), 90, 1000 + zigzag(i) / 6)));

  it('loses the jumps of the positions, in place and in height', () => {
    for (const p of smoothTrack(noisy).points.slice(5, -5)) {
      expect(Math.abs(metres(p)[1])).toBeLessThan(6);
      expect(Math.abs(p[8]! - 1000)).toBeLessThan(2);
    }
  });

  it('keeps its times, its speeds and the track as received', () => {
    const before = JSON.stringify(noisy);
    const smooth = smoothTrack(noisy);
    expect(smooth.points.map(p => [p[0], p[3], p[5], p[6]])).toEqual(noisy.points.map(p => [p[0], p[3], p[5], p[6]]));
    expect(JSON.stringify(noisy)).toBe(before);
  });

  it('does not cut the turns', () => {
    const radius = 2000, rate = 100 / radius;                 // a tight turn: 2.9 degrees per second
    const turn = flight(Array.from({ length: 30 }, (_, i) => {
      const a = i * 4 * rate;
      return point(i * 4, radius * Math.sin(a), -radius * (1 - Math.cos(a)), (90 + a * 180 / Math.PI) % 360);
    }));
    smoothTrack(turn).points.forEach((p, i) => {
      const [x, y] = metres(p), [u, v] = metres(turn.points[i]);
      expect(Math.hypot(x - u, y - v)).toBeLessThan(25);
    });
  });

  it('believes the positions when the track sent in a turn is old', () => {
    // As BAF674 on 22 December 2026: a position every 15 s, and the same track twice in the turn
    const radius = 5000, a = (i: number) => i * 15 * 100 / radius;
    const turn = flight(Array.from({ length: 10 }, (_, i) =>
      point(i * 15, radius * Math.sin(a(i)), -radius * (1 - Math.cos(a(i))), 90 + a(i % 2 ? i - 1 : i) * 180 / Math.PI)));
    smoothTrack(turn).points.forEach((p, i) => {
      const [x, y] = metres(p), [u, v] = metres(turn.points[i]);
      expect(Math.hypot(x - u, y - v)).toBeLessThan(30);
    });
  });

  it('still starts and ends where its estimated parts do', () => {
    const joined = smoothTrack({ ...noisy, before: [point(-4, -400, 0, 90)], after: [point(240, 24_000, 0, 90)] });
    for (const i of [0, 59]) expect(metres(joined.points[i])[1]).toBeCloseTo(zigzag(i), 1);
  });

  it('is left alone where the aircraft sent no speed, and across a long gap', () => {
    const silent = flight([point(0, 0, 0, null), point(4, 400, 80, null), point(8, 800, -30, null), point(500, 9000, 500, null)]);
    smoothTrack(silent).points.forEach((p, i) => metres(p).forEach((v, k) => expect(v).toBeCloseTo(metres(silent.points[i])[k], 3)));
  });
});

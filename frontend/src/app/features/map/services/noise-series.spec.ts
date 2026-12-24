import { describe, expect, it } from 'vitest';
import { NoiseIndicators, StationNoise } from '../../../core/models/geo-json.models';
import { endOf, inside, liveSeries, pastSeries, stairs, summary, ticks, unknown, dialBins } from './noise-series';

const day = (runs: StationNoise['runs'], gaps: StationNoise['gaps'] = [], seconds = 86_400) =>
  pastSeries({ pointId: 'P', pointName: 'P', fromUtc: 1000, toUtc: 1000 + seconds, runs, gaps, levels: {} as NoiseIndicators });
const all = (s: ReturnType<typeof day>) => ({ from: s.from, to: endOf(s) });

describe('the noise of a station', () => {
  it('is summed up as energy over the time with data, silence included', () => {
    const s = day([{ first: 10, lp_dB: Array(100).fill(70) }], [], 1000);
    expect(summary(s, all(s))).toMatchObject({ events: 1, n70: 1, lamax: 70 });
    expect(summary(s, all(s)).laeq).toBeCloseTo(60, 6);
    const half = day([{ first: 10, lp_dB: Array(100).fill(70) }], [{ fromUtc: 1500, toUtc: 2000 }], 1000);
    expect(summary(half, all(half)).laeq).toBeCloseTo(63.01, 2);
    expect(summary(s, { from: 1010, to: 1110 }).laeq).toBeCloseTo(70, 6);
    expect(summary(s, { from: 1500, to: 1600 })).toEqual({ laeq: null, lamax: null, events: 0, n70: 0 });
  });

  it('counts an aircraft heard again after 30 s of silence as another event', () => {
    const s = day([{ first: 0, lp_dB: [60, 71, 69, 72] }, { first: 20, lp_dB: [65] }, { first: 60, lp_dB: [50] }]);
    expect(summary(s, all(s))).toMatchObject({ events: 2, n70: 1, lamax: 72 });
  });

  it('is drawn in steps of one second, cut where nothing is heard', () => {
    const s = day([{ first: 0, lp_dB: [60, 65] }, { first: 5, lp_dB: [70] }]);
    expect(stairs(s, { from: 1000, to: 1010 }, 100)).toEqual([
      [{ x: 0, dB: 60 }, { x: 10, dB: 60 }, { x: 10, dB: 65 }, { x: 20, dB: 65 }],
      [{ x: 50, dB: 70 }, { x: 60, dB: 70 }],
    ]);
  });

  it('never loses the loudest second when a pixel holds many', () => {
    const s = day([{ first: 40_000, lp_dB: [50, 51, 88.5, 52] }]);
    const drawn = stairs(s, all(s), 300).flat();
    expect(Math.max(...drawn.map(c => c.dB))).toBe(88.5);
    expect(drawn.length).toBeLessThan(10);
  });

  it('keeps what is unknown apart from silence', () => {
    const s = day([], [{ fromUtc: 1100, toUtc: 1200 }], 300);
    expect(unknown(s, all(s))).toEqual([{ from: 1100, to: 1200 }]);
  });

  it('of Live has steps of 10 seconds, with holes where nothing was recorded', () => {
    const at = (s: number) => new Date(s * 1000).toISOString();
    const s = liveSeries([
      { capturedAtUtc: at(1000), leq_dB: 60, lmax_dB: 65, aircraftCount: 1, seconds: 10 },
      { capturedAtUtc: at(1030), leq_dB: null, lmax_dB: null, aircraftCount: 0, seconds: 10 },
    ], 10)!;
    expect([...s.seconds]).toEqual([10, 0, 0, 10]);
    expect(summary(s, all(s)).laeq).toBeCloseTo(56.99, 2);
    expect(liveSeries([], 10)).toBeNull();
  });

  it('is zoomed without leaving the period, down to 30 steps', () => {
    const s = day([]);
    expect(inside(s, 900, 1100)).toEqual({ from: 1000, to: 1200 });
    expect(inside(s, 5000, 5001)).toEqual({ from: 4985.5, to: 5015.5 });
    expect(inside(s, 0, 1e9)).toEqual(all(s));
  });

  it('has round times at the airport', () => {
    expect(ticks({ from: 82_800, to: 169_200 }, 560, 3600)).toEqual([82_800, 93_600, 104_400, 115_200, 126_000, 136_800, 147_600, 158_400, 169_200]);
    expect(ticks({ from: 103, to: 133 }, 560, 0)).toEqual([105, 110, 115, 120, 125, 130]);
  });

  it('sums up the day as a clock, and tells silence from no data', () => {
    const day = pastSeries({ pointId: 'P', pointName: 'P', fromUtc: 86_400, toUtc: 86_400 + 1200, runs: [{ first: 290, lp_dB: Array.from({ length: 20 }, (_, i) => 60 + i) }],
                             gaps: [{ fromUtc: 86_400 + 600, toUtc: 86_400 + 900 }], levels: null as never });
    const bins = dialBins(day, utc => (utc + 3600) % 86_400);
    expect(bins.map(b => b.dB)).toEqual([69, 79, null, null]);
    expect(bins.map(b => b.known)).toEqual([true, true, false, true]);
    expect(bins[1].second).toBe(3900);
  });
});

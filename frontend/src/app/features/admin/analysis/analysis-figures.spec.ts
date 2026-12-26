import { describe, expect, it } from 'vitest';
import { NoisePass } from '../../../core/models/geo-json.models';
import { lasting, axisOf, columns, empty, fit, flightOf, fromHours, fromRuns, leq, pan, passRow, signed, summary, timeStep, zoom, longestHole } from './analysis-figures';

const START = 1_798_228_800;   // a whole hour
const utc = (s: number) => new Date((START + s) * 1000).toISOString();
const pass = (enter: number, seconds: number, loudest: number, lmax: number): NoisePass =>
  ({ icao24: 'abc123', callsign: 'TST1 ', startUtc: utc(enter), loudestUtc: utc(loudest), lmax_dB: lmax, sel_dB: lmax + 10, distance_m: 800, durationSeconds: seconds });

function meter(length: number, level: number, bump?: { at: number; top: number }): Float32Array {
  const s = new Float32Array(length).fill(level);
  if (bump) for (let i = -20; i <= 20; i++) s[bump.at + i] = Math.max(level, bump.top - Math.abs(i));
  return s;
}

describe('series', () => {
  it('puts the hours of a meter end to end and leaves a missing hour unknown', () => {
    const s = fromHours([{ start: START, levels: [40, null, 42] }, { start: START + 7200, levels: [50] }], START, 7300);
    expect([s[0], s[2], s[7200]]).toEqual([40, 42, 50]);
    expect(Number.isNaN(s[1]) && Number.isNaN(s[3600])).toBe(true);
  });
  it('drops what falls outside the period', () => {
    const s = fromHours([{ start: START - 3600, levels: new Array(3600).fill(33).concat() }], START, 10);
    expect(Number.isNaN(s[0])).toBe(true);
  });
  it('keeps the computed level only where an aircraft is heard', () => {
    const s = fromRuns([{ first: 5, lp_dB: [60, 61] }], 10);
    expect([s[5], s[6]]).toEqual([60, 61]);
    expect(Number.isNaN(s[4]) && Number.isNaN(s[7])).toBe(true);
  });
  it('gives the lowest and highest value of each column', () => {
    const s = Float32Array.from([1, 5, 3, NaN, NaN, NaN, 9, 2]);
    const c = columns(s, 0, 8, 4);
    expect([c.low[0], c.high[0], c.low[3], c.high[3]]).toEqual([1, 5, 2, 9]);
    expect(Number.isNaN(c.low[2])).toBe(true);
  });
  it('sets the axis on tens of decibels, with room above the peak', () => {
    expect(axisOf(Float32Array.from([34.2, 70]), empty(3))).toEqual([30, 80]);
    expect(axisOf(empty(4))).toEqual([30, 90]);
  });
  it('averages energies', () => {
    expect(leq(Float32Array.from([60, 60, NaN]), 0, 3)).toBeCloseTo(60);
    expect(leq(Float32Array.from([50, 70]), 0, 2)).toBeCloseTo(67.04, 1);
    expect(leq(empty(3), 0, 3)).toBeNull();
  });
});

describe('view', () => {
  it('stays inside the day and never gets shorter than half a minute', () => {
    expect(fit({ from: -50, to: 50 }, 86400)).toEqual({ from: 0, to: 100 });
    expect(fit({ from: 100, to: 101 }, 86400)).toEqual({ from: 100, to: 130 });
    expect(fit({ from: 0, to: 999999 }, 86400)).toEqual({ from: 0, to: 86400 });
  });
  it('zooms around the second under the pointer', () => {
    const v = zoom({ from: 0, to: 1000 }, 250, .5, 86400);
    expect(v).toEqual({ from: 125, to: 625 });
  });
  it('pans without changing the span', () => {
    expect(pan({ from: 100, to: 300 }, -500, 86400)).toEqual({ from: 0, to: 200 });
    expect(pan({ from: 100, to: 300 }, 1e9, 86400)).toEqual({ from: 86200, to: 86400 });
  });
  it('chooses a step that keeps the time marks apart', () => {
    expect(timeStep(86400)).toBe(10800);
    expect(timeStep(600)).toBe(120);
    expect(timeStep(40)).toBe(5);
  });
});

describe('passes', () => {
  it('reads the entry, the exit and the peak of the meter inside the zone', () => {
    const row = passRow(pass(1000, 80, 1040, 72), START, meter(3600, 40, { at: 1043, top: 75 }));
    expect([row.enter, row.loudest, row.leave]).toEqual([1000, 1040, 1080]);
    expect(row).toMatchObject({ callsign: 'TST1', measuredMax: 75, measuredAt: 1043, background: 40, gap: -3, lag: 3, state: 'clear' });
  });
  it('says when the aircraft does not stand out of the local noise', () => {
    expect(passRow(pass(1000, 80, 1040, 52), START, meter(3600, 48, { at: 1040, top: 54 })).state).toBe('masked');
  });
  it('says when the measure has a hole near the maximum: the level read is only a floor', () => {
    // The link of the meter drops while the level rises, as at station 106 on 26 December 2026.
    const cut = meter(3600, 40, { at: 1040, top: 80 });
    for (let i = 1036; i < 1053; i++) cut[i] = NaN;
    const row = passRow(pass(1000, 80, 1040, 78), START, cut);
    expect(row).toMatchObject({ state: 'incomplete', hole: 17, gap: null, lag: null });
    expect(row.measuredMax).toBeLessThan(80);
    expect(summary([row]).clear).toBe(0);
  });
  it('keeps a pass that lost a second or two, or whose hole is far from the maximum', () => {
    const near = meter(3600, 40, { at: 1040, top: 75 }), far = meter(3600, 40, { at: 1040, top: 75 });
    near[1037] = near[1038] = near[1044] = NaN;
    for (let i = 1065; i < 1080; i++) far[i] = NaN;
    expect(passRow(pass(1000, 80, 1040, 72), START, near)).toMatchObject({ state: 'clear', hole: 2, gap: -3 });
    expect(passRow(pass(1000, 80, 1040, 72), START, far)).toMatchObject({ state: 'clear', hole: 0 });
  });
  it('measures the longest hole', () => {
    const s = meter(100, 40, { at: 50, top: 41 });
    for (const i of [10, 11, 12, 20, 21, 22, 23, 24, 99]) s[i] = NaN;
    expect([longestHole(s, 0, 99), longestHole(s, 0, 15), longestHole(s, 22, 500), longestHole(s, 30, 60), longestHole(s, 9, 10)]).toEqual([5, 3, 5, 0, 3]);
  });
  it('says when the meter recorded nothing', () => {
    const row = passRow(pass(1000, 80, 1040, 60), START, empty(3600));
    expect(row).toMatchObject({ state: 'unmeasured', measuredMax: null, gap: null, lag: null });
  });
  it('sums up only the passes that stand out', () => {
    const rows = [
      passRow(pass(1000, 80, 1040, 72), START, meter(3600, 40, { at: 1040, top: 75 })),
      passRow(pass(2000, 80, 2040, 71), START, meter(3600, 40, { at: 2040, top: 70 })),
      passRow(pass(3000, 80, 3040, 50), START, meter(3600, 48)),
    ];
    expect(summary(rows)).toEqual({ clear: 2, mean: -1, absolute: 2, within3: 2 });
    expect(summary([])).toEqual({ clear: 0, mean: null, absolute: null, within3: 0 });
  });
  it('finds the flight of a pass by its aircraft and its time', () => {
    const tracks = [{ icao24: 'abc123', startUtc: 100, endUtc: 500 }, { icao24: 'abc123', startUtc: 9000, endUtc: 9500 }];
    expect(flightOf(tracks, 'abc123', 9100)).toBe(tracks[1]);
    expect(flightOf(tracks, 'zzz', 9100)).toBeUndefined();
  });
  it('writes a duration in the unit that fits', () => {
    expect([lasting(45), lasting(80), lasting(86400), lasting(5400)]).toEqual(['45 s', '1 min 20 s', '24 h 00 min', '1 h 30 min']);
  });
  it('writes a gap with its sign', () => {
    expect([signed(2.04), signed(-3.5), signed(0), signed(null)]).toEqual(['+2.0', '−3.5', '0.0', '–']);
  });
});

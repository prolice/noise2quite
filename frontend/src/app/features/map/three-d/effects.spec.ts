import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { FootprintProfileDto } from '../../../core/models/footprint.models';
import { columnHeight } from './columns';
import { curtainGeometry, exactly } from './glow';
import { Footprints, MAX_SOURCES, NoiseSource, radiiOf } from './ground-noise';

const profile = (scale = 1): FootprintProfileDto => ({ azimuthStepDeg: 2, thresholdsDb: [40, 50, 60, 70], profileAltitudeFt: 0, computedAtUtc: '', cacheKey: '',
  radiiMetersByThresh: [4000, 2000, 1000, 10].map(r => Array.from({ length: 180 }, (_, i) => r * scale + i)) });
const at = (icao24: string, altitudeFt = 2000): NoiseSource => ({ icao24, x: 0, y: 0, heading: 0, altitudeFt });

describe('noise on the ground', () => {
  it('shows what the server computed, asked once while the aircraft stays at its height', () => {
    const ask = vi.fn(() => of(profile())), f = new Footprints(ask);
    f.of([at('a')], 100, 0);
    for (let s = 1; s < 60; s++) expect(f.of([at('a')], 100 + s, s * 1000)).toHaveLength(1);
    expect(ask).toHaveBeenCalledTimes(1);
    f.of([at('a', 2400)], 160, 61_000);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('asks one aircraft at a time, and never faster than once per second', () => {
    const answers: Subject<FootprintProfileDto>[] = [];
    const ask = vi.fn(() => { const s = new Subject<FootprintProfileDto>(); answers.push(s); return s; }), f = new Footprints(ask);
    const all = Array.from({ length: 10 }, (_, i) => at(`${i}`));
    for (let ms = 0; ms < 5000; ms += 16) f.of(all, 100, ms);
    expect(ask).toHaveBeenCalledTimes(1);
    answers[0].next(profile());
    f.of(all, 100, 5000);
    f.of(all, 100, 5016);
    expect(ask).toHaveBeenCalledTimes(2);
    for (let ms = 6000; ms < 40_000; ms += 1000) { answers[answers.length - 1].next(profile()); f.of(all, 100, ms); }
    expect(f.of(all, 100, 50_000)).toHaveLength(MAX_SOURCES);
  });

  it('hides a footprint that no longer fits, instead of showing a wrong one', () => {
    const waiting = new Subject<FootprintProfileDto>();
    const ask = vi.fn().mockReturnValueOnce(of(profile())).mockReturnValue(waiting), f = new Footprints(ask);
    f.of([at('a')], 100, 0);
    expect(f.of([at('a', 2600)], 100, 2000)).toHaveLength(1);
    expect(f.of([at('a', 5000)], 100, 4000)).toHaveLength(0);
    expect(f.of([at('a')], 5000, 6000)).toHaveLength(0);
  });

  it('does not insist after a refusal', () => {
    const ask = vi.fn(() => throwError(() => new Error())), f = new Footprints(ask);
    for (let ms = 0; ms < 20_000; ms += 500) expect(f.of([at('a')], 100, ms)).toEqual([]);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('keeps the colours of the legend', () => {
    expect(exactly('#ff8000').toArray().map(v => Math.round(v * 255))).toEqual([255, 128, 0]);
  });

  it('gives the graphics card the four radii of each direction, from the nose', () => {
    const r = radiiOf(profile());
    expect(r.length).toBe(720);
    expect([...r.slice(0, 4)]).toEqual([4000, 2000, 1000, 10]);
    expect([...r.slice(90 * 4, 90 * 4 + 2)]).toEqual([4090, 2090]);
  });
});

describe('altitude curtains and columns', () => {
  it('hang from the path to the relief, without crossing a hole of the record', () => {
    const t = [0, 1, 2, 3, 4, 60, 61, 62, 63], path = { t, x: t, y: t, z: t.map(() => 500) };
    const g = curtainGeometry(path, () => 180), z = [...g.getAttribute('position').array].filter((_, i) => i % 3 === 2);
    expect(new Set(z)).toEqual(new Set([500, 180]));
    expect(g.index!.count / 6).toBe(3);   // 0-2-4 and 61-63
  });

  it('are higher for a louder level', () => {
    expect(columnHeight(80)).toBeGreaterThan(columnHeight(60));
    expect(columnHeight(31)).toBe(60);
  });
});

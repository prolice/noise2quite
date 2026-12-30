import { describe, expect, it } from 'vitest';
import { ForecastDay } from '../../../core/models/forecast.models';
import { PlaceTrialAircraft } from '../../../core/models/setting.models';
import { changedCells, sweepShape } from '../forecast/forecast-lab-figures';
import { heightY, nearArc, overheadZone, ranks, sideX } from '../which-aircraft/place-lab-figures';
import { same } from './setting-lab';

const plane = (id: string) => ({ id }) as PlaceTrialAircraft;
const day = (levels: string[], blockHours = 3) => ({ blockHours, stations: { F1: levels.map(level => ({ level })) } }) as unknown as ForecastDay;

describe('trials of the settings', () => {
  it('knows when nothing was changed', () => {
    expect(same({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(same({ a: 1 }, { a: 2 })).toBe(false);
    expect(same(null, null)).toBe(false);
  });

  it('counts the blocks that change, only when they have the same length', () => {
    expect(changedCells(day(['Calm', 'Busy']), day(['Calm', 'Medium']))).toBe(1);
    expect(changedCells(day(['Calm']), day(['Calm'], 6))).toBeNull();
  });

  it('does not make a small difference look like a big one', () => {
    const point = (value: number, right: number) => ({ value, right, opposite: 0, checks: 1 });
    const shape = sweepShape([point(1, .69), point(5, .71)], 3)!;
    expect(shape.high - shape.low).toBeGreaterThanOrEqual(.1);
    expect(shape.dots[0].y - shape.dots[1].y).toBeLessThan(60);
    expect(sweepShape([point(1, .5)], 1)).toBeNull();
  });

  it('draws the cone at its angle, and cuts it at the height', () => {
    expect(overheadZone(45, 2000)).toBe(`M${sideX(0)} ${heightY(0)}L${sideX(2000).toFixed(1)} ${heightY(2000).toFixed(1)}L${sideX(0)} ${heightY(2000).toFixed(1)}Z`);
    expect(nearArc(1000).startsWith(`M${sideX(1000).toFixed(1)} `)).toBe(true);
  });

  it('follows each aircraft from one answer to the other', () => {
    const r = ranks([plane('a'), plane('b')], [plane('b'), plane('c')]);
    expect(r.map(x => [x.id, x.from, x.to])).toEqual([['b', 1, 0], ['c', -1, 1], ['a', 0, -1]]);
  });
});

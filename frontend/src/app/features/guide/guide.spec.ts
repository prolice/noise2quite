import { describe, expect, it } from 'vitest';
import { levelAt } from '../docs/sound';
import { PAGES, LABS } from './guide-text';
import { GUIDE_DE } from './text-de';
import { GUIDE_EN } from './text-en';
import { GUIDE_FR } from './text-fr';
import { GUIDE_NL } from './text-nl';
import {
  TURN, WHO, annoyedByAircraft, annoyedByRoad, fixes, headwind, leqOf, levelOfPass, passAt, pressureShift, rebuilt, runwayFor,
  secondsAbove, selOfPass, sleepDisturbed, truth, worstGap, zoneOf,
} from './guide-maths';
import { EBCI } from '../welcome/airports';

const numbers = (text: string) => (text.match(/\d+/g) ?? []).sort().join(' ');
const shape = (x: unknown): unknown => Array.isArray(x) ? x.map(shape) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, shape(v)])) : typeof x;
const texts = (x: unknown): string[] => typeof x === 'string' ? [x] : x && typeof x === 'object' ? Object.values(x).flatMap(texts) : [];

describe('guide', () => {
  it.each([['French', GUIDE_FR], ['Dutch', GUIDE_NL], ['German', GUIDE_DE]])('says as much in %s as in English, with the same figures', (_, guide) => {
    expect(shape(guide)).toEqual(shape(GUIDE_EN));
    const here = texts(guide), there = texts(GUIDE_EN);
    here.forEach((text, i) => expect(numbers(text), there[i]).toBe(numbers(there[i])));
    expect(here.filter(text => !text.trim())).toEqual([]);
  });

  it('puts each drawing after a part that exists', () => {
    for (const page of PAGES) for (const at of Object.keys(LABS[page])) expect(+at).toBeLessThan(GUIDE_EN.pages[page].parts.length);
  });

  it('gives the shares of the European directive, as the WHO states them at its own limits', () => {
    expect(annoyedByAircraft(WHO.lden)).toBeCloseTo(9.4, 1);     // "10 % highly annoyed" at 45 dB Lden
    expect(sleepDisturbed(WHO.lnight)).toBeCloseTo(11.3, 1);     // "11 % highly sleep-disturbed" at 40 dB Lnight
    expect(annoyedByAircraft(55)).toBeCloseTo(26.7, 1);
    expect(annoyedByRoad(55)).toBeCloseTo(11, 1);
    for (let l = 46; l <= 75; l++) expect(annoyedByAircraft(l)).toBeGreaterThan(annoyedByRoad(l));
    expect(annoyedByAircraft(200)).toBe(100);
  });

  it('names the zone of the Walloon plan', () => {
    expect([55.9, 56, 60.9, 61, 65.9, 66, 69.9, 70].map(zoneOf)).toEqual([null, 'D′', 'D′', 'C′', 'C′', 'B′', 'B′', 'A′']);
  });

  it('draws a pass: loudest overhead, 6 dB less at twice the distance, and an energy that is the sum of its seconds', () => {
    const p = passAt(600);
    expect(p.max).toBeCloseTo(levelAt(600, 'departure'), 6);
    expect(levelOfPass(p, 0)).toBe(p.max);
    expect(levelOfPass(p, Math.sqrt(3) * 600 / p.speed)).toBeCloseTo(p.max - 6.02, 2);
    let energy = 0;
    for (let t = -4000; t <= 4000; t += .05) energy += 10 ** (levelOfPass(p, t) / 10) * .05;
    expect(selOfPass(p)).toBeCloseTo(10 * Math.log10(energy), 1);
    expect(secondsAbove(p, p.max)).toBe(0);
    const long = secondsAbove(p, p.max - 10);
    expect(levelOfPass(p, long / 2)).toBeCloseTo(p.max - 10, 6);
    expect(leqOf(85, 0, 3600)).toBeNull();
    expect(leqOf(85, 1, 3600)).toBeCloseTo(49.4, 1);
    expect(leqOf(85, 2, 3600)! - leqOf(85, 1, 3600)!).toBeCloseTo(3.01, 2);
  });

  it('takes off into the wind, on the runway of Charleroi', () => {
    const ends = EBCI.runways[0].ends;
    expect(runwayFor(ends, 250).id).toBe('24');
    expect(runwayFor(ends, 60).id).toBe('06');
    expect(runwayFor(ends, 0).id).toBe('06');
    expect(headwind(245.47, 10, 245.47)).toBeCloseTo(10, 6);
    expect(headwind(65.47, 10, 245.47)).toBeCloseTo(-10, 6);
    expect(pressureShift(1013.25)).toBe(0);
    expect(pressureShift(983.25)).toBeCloseTo(-247, 0);
  });

  it('follows the turn with a curve where straight lines cut it', () => {
    expect(truth(0)).toMatchObject({ x: 0, y: 0 });
    const end = truth(1e4 / TURN.speed);
    expect(end.x).toBeCloseTo(TURN.straight + TURN.radius, 6);
    const list = fixes(30, 7);
    expect(list.length).toBeGreaterThan(3);
    expect(rebuilt(list, list[1].t, 'curve')).toMatchObject({ x: list[1].x, y: list[1].y });
    expect(rebuilt(list, 0, 'lines')).toBeNull();
    const [dots, lines, curve] = (['dots', 'lines', 'curve'] as const).map(j => worstGap(list, j));
    expect(dots).toBeGreaterThan(3000);
    expect(lines).toBeGreaterThan(300);
    expect(curve).toBeLessThan(lines / 4);
    expect(worstGap(fixes(5), 'lines')).toBeLessThan(20);
  });
});

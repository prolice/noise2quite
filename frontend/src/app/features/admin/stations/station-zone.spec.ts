import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, ownSettings } from '../../../core/models/station.models';
import { knobOf, sameListening, sameZone } from './station-figures';
import { RunwayStrip, follows, placeOf, suggestionFor, zoneOf } from './station-zone';

const runways = (JSON.parse(readFileSync('public/aero/ebci.json', 'utf8')) as { runways: RunwayStrip[] }).runways;
const at = (lat: number, lon: number) => placeOf(lat, lon, runways)!;

describe('zone of a station', () => {
  it('measures along the axis and beside it', () => {
    const jumet = at(50.444072, 4.411161), ransart = at(50.463214, 4.479092);      // VNT107, VNT119
    expect([jumet.runway, Math.round(jumet.along / 50) * 50, Math.round(jumet.aside / 10) * 10]).toEqual(['06/24', 2300, 370]);
    expect([ransart.along, Math.round(ransart.aside / 10) * 10]).toEqual([0, 430]);
  });

  it('tells beside, near and far apart', () => {
    expect(zoneOf(at(50.463214, 4.479092))).toBe('BesideRunway');
    expect(zoneOf(at(50.444072, 4.411161))).toBe('NearAxis');
    expect(zoneOf(at(50.42357, 4.327381))).toBe('Far');                             // VNT110, 8.6 km
    expect(zoneOf({ runway: '', along: 0, aside: 50 })).toBe('NearAxis');
    expect(zoneOf({ runway: '', along: 3000, aside: 1200 })).toBe('Far');
    expect(placeOf(50, 4, [])).toBeNull();
  });

  it('suggests only what was measured, for landings only', () => {
    const s = suggestionFor('BesideRunway')!, now = { coneHalfAngleDeg: 80, influenceRadiusKm: 5, settings: DEFAULT_SETTINGS };
    expect(s.settings).toEqual({ softGroundLandingPercent: 75 });
    expect([follows(s, now), follows(s, { ...now, settings: { ...now.settings, ...s.settings } })]).toEqual([false, true]);
    expect([suggestionFor('NearAxis'), suggestionFor('Far'), suggestionFor('Custom')]).toEqual([null, null, null]);
  });

  it('counts the zone apart from the levels, and landings follow the others by default', () => {
    const now = { coneHalfAngleDeg: 80, influenceRadiusKm: 5, settings: DEFAULT_SETTINGS }, far = { ...now, settings: { ...now.settings, zone: 'Far' as const } };
    expect([sameListening(now, far), sameZone(now, far)]).toEqual([true, false]);
    expect(knobOf({ ...DEFAULT_SETTINGS, softGroundPercent: 60 }, 'softGroundLandingPercent')).toBe(60);
    expect(ownSettings({ ...DEFAULT_SETTINGS, softGroundLandingPercent: 75, zone: 'Far' })).toBe('75 % soft ground for landings');
  });
});

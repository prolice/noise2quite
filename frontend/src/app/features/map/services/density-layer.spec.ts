import { gzipSync } from 'node:zlib';
import * as L from 'leaflet';
import { describe, expect, it } from 'vitest';
import { FlightDensity } from '../../../core/models/density.models';
import { DENSITY_RAMPS, densityAt, densityColour, densityPlace, densityTicks, readDensity } from './density-layer';

const EARTH = 6_378_137, X = EARTH * 4.45 * Math.PI / 180 / 400, Y = EARTH * Math.log(Math.tan(Math.PI / 4 + 50.46 * Math.PI / 360)) / 400;

describe('the flight density', () => {
  // Three columns and two rows, the airport in the one in the middle of the south.
  const data: FlightDensity = { airport: 'EBCI', lat: 50.46, lon: 4.45, days: 10, from: '2026-12-01', to: '2026-12-10', x: Math.floor(X) - 1, y: Math.floor(Y), width: 3, height: 2, cellM: 400, withinM: 500, belowFt: 10_000, knownKm: 30,
    cells: gzipSync(new Uint8Array(new Uint16Array([0, 400, 20, 0, 1000, 0, 0, 30, 0, 0, 0, 0]).buffer)).toString('base64') };

  it('reads the flights a day of a place, and those of the night', async () => {
    const grid = await readDensity(data);
    expect(grid.most).toBe(100);
    expect(densityAt(data, grid, L.latLng(50.46, 4.45))).toEqual({ day: 40, night: 3 });
    expect(densityAt(data, grid, L.latLng(50.46, 4.9)), 'outside the squares').toBeNull();
    expect(densityAt(data, grid, L.latLng(51.2, 4.45)), 'where some flights are missing').toBeNull();
  });

  it('puts numbers on the scale from few to many', () => {
    expect([densityPlace(0, 300), densityPlace(300, 300)]).toEqual([0, 1]);
    expect(densityTicks(280)).toEqual([1, 3, 10, 30, 100]);
    expect(densityTicks(700)).toEqual([1, 10, 100]);
    expect(densityTicks(1.2)).toEqual([1]);
  });

  it('is the strongest where there are the most flights, on a dark map and on a light one', () => {
    const light = (t: number, ramp: 'dark' | 'light') => { const [r, g, b] = densityColour(t, DENSITY_RAMPS[ramp]); return .2126 * r + .7152 * g + .0722 * b; };
    const steps = Array.from({ length: 21 }, (_, i) => i / 20);
    for (let i = 1; i < steps.length; i++) {
      expect(light(steps[i], 'dark')).toBeGreaterThan(light(steps[i - 1], 'dark'));
      expect(light(steps[i], 'light')).toBeLessThan(light(steps[i - 1], 'light'));
    }
    expect(densityColour(0, DENSITY_RAMPS.dark)[3]).toBe(0);
  });
});

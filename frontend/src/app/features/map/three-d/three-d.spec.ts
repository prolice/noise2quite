import { RouteCorridor } from '../../../core/models/route-check.models';
import { volumeGeometry } from './corridor-volumes';
import { describe, expect, it, vi } from 'vitest';
import { haversineM } from '../../../core/geo/geo';
import { HistoryPoint, HistoryTrack } from '../../../core/models/history.models';
import { aircraftModel, lengthOf } from './aircraft-model';
import { LOOKS, keepLights, mapStyle } from './basemap-3d';
import { FlightPath } from './flight-path';
import { ribbonGeometry } from './glow';
import { GROUND_M, Ground } from './ground';
import { LocalFrame } from './local-frame';

const frame = new LocalFrame(50.46, 4.45);
/** Pictures where every point is at this height. */
const flatAt = (metres: number) => async () => {
  const v = metres + 32768, p = new Uint8ClampedArray(512 * 512 * 4);
  for (let i = 0; i < p.length; i += 4) { p[i] = v >> 8; p[i + 1] = v & 255; p[i + 2] = (v % 1) * 256; }
  return p;
};

describe('metres around the airport', () => {
  it('puts a place at its real distance, east and north', () => {
    const [x, y] = frame.toLocal(50.50, 4.50);
    expect(x).toBeGreaterThan(0);
    expect(Math.hypot(x, y) / haversineM(50.46, 4.45, 50.50, 4.50)).toBeCloseTo(1, 2);
    const [lon, lat] = frame.toLngLat(x, y);
    expect(lat).toBeCloseTo(50.50, 9);
    expect(lon).toBeCloseTo(4.50, 9);
  });
});

describe('ground', () => {
  it('reads the heights once, from the pictures of the relief around the airport', async () => {
    const read = vi.fn(flatAt(187.5)), ground = await Ground.load(frame, read);
    expect(ground.at(0, 0)).toBeCloseTo(187.5, 2);
    expect(ground.at(1e9, -1e9)).toBeCloseTo(187.5, 2);   // outside: the closest height known
    const urls = read.mock.calls.map(c => c[0 as never] as string);
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls.length).toBeLessThanOrEqual(25);
    expect(urls.every(u => /^https:\/\/tiles\.mapterhorn\.com\/11\/\d+\/\d+\.webp$/.test(u))).toBe(true);
  });

  it('is at sea level when it could not be read', () => {
    expect(Ground.flat.at(1200, GROUND_M)).toBe(0);
  });
});

/** An aircraft that goes north at 100 m/s and climbs, one position every 4 seconds. */
function track(points: HistoryPoint[], more: Partial<HistoryTrack> = {}): HistoryTrack {
  return { id: 'a', icao24: 'a', callsign: 'TEST', startUtc: 1000, endUtc: 1000 + points[points.length - 1][0],
           before: [], after: [], points, takeoffS: null, landingS: null, kind: 'Departure', ...more } as unknown as HistoryTrack;
}
const north = (n: number, height: (s: number) => number, east = (_: number) => 0): HistoryPoint[] => Array.from({ length: n }, (_, i) => {
  const s = i * 4, [lon, lat] = frame.toLngLat(east(s), s * 100);
  return [s, lat, lon, 0, 0, 194.4, 0, 0, height(s)] as unknown as HistoryPoint;
});

describe('path of a flight', () => {
  it('goes where the replay places the aircraft, at the same second', () => {
    const path = FlightPath.of(track(north(20, s => 500 + s * 10)), frame, Ground.flat), at = path.at(1040)!;
    expect(at[0]).toBeCloseTo(0, 0);
    expect(at[1] / 4000).toBeCloseTo(1, 2);
    expect(at[2]).toBeCloseTo(900, 0);
    expect(path.at(999)).toBeNull();
    expect(path.at(1077)).toBeNull();
  });

  it('climbs without steps, though the altitude comes rounded', () => {
    const steps = FlightPath.of(track(north(40, s => 500 + Math.floor(s / 20) * 100)), frame, Ground.flat);
    const rise = steps.z.slice(30, 120).map((z, i, all) => i ? z - all[i - 1] : 5);
    expect(Math.max(...rise)).toBeLessThan(11);
    expect(Math.min(...rise)).toBeGreaterThan(0);
  });

  it('never goes under the ground', async () => {
    const ground = await Ground.load(frame, flatAt(187));
    expect(Math.min(...FlightPath.of(track(north(20, () => 150)), frame, ground).z)).toBeGreaterThanOrEqual(186.9);
  });

  it('keeps a hole of the record as a hole', () => {
    const points = north(40, () => 1000).filter(p => p[0] < 40 || p[0] > 140);
    const path = FlightPath.of(track(points), frame, Ground.flat);
    expect(path.at(1090)).toBeNull();
    expect(path.at(1020)).not.toBeNull();
    expect(path.at(1150)).not.toBeNull();
    expect(ribbonGeometry(path).index!.count).toBe((path.t.length - 2) * 6);
  });

  it('leans in a turn, on the side of the turn, and stays level on a straight line', () => {
    const straight = FlightPath.of(track(north(20, () => 1000)), frame, Ground.flat).attitude(1040, false);
    expect(straight.bank).toBeCloseTo(0, 2);
    const right = FlightPath.of(track(north(20, () => 1000, s => s * s * 0.8)), frame, Ground.flat).attitude(1040, false);
    expect(right.bank).toBeGreaterThan(0.05);
    expect(right.bank).toBeLessThanOrEqual(0.5);
  });

  it('points its nose up in a climb and is flat on the ground', () => {
    const up = FlightPath.of(track(north(20, s => 500 + s * 10)), frame, Ground.flat).attitude(1040, false);
    expect(up.pitch).toBeCloseTo(Math.atan(0.1) + 0.05, 2);
    expect(up.climb).toBeCloseTo(10, 0);
    expect(FlightPath.of(track(north(20, () => 0)), frame, Ground.flat).attitude(1040, false).pitch).toBe(0);
  });

  it('forgets in Live what is too old', () => {
    const path = new FlightPath(0, Ground.flat);
    for (let s = 0; s < 400; s++) path.push(s, s, 0, 100);
    path.forget(100);
    expect([path.t[0], path.x[0], path.t.length]).toEqual([100, 100, 300]);
    expect(path.at(50)).toBeNull();
  });
});

describe('look of the 3D map', () => {
  it('has a model for every kind of traffic, with the right size', () => {
    expect(aircraftModel('NarrowBody').children.length).toBe(1);
    expect(aircraftModel('FireVehicle').children.length).toBe(1);
    expect(lengthOf('QuadJet')).toBeGreaterThan(lengthOf('NarrowBody'));
    expect(lengthOf('LightPropeller')).toBeLessThan(10);
  });

  it('keeps only the lights of the picture of the Earth at night', () => {
    const p = new Uint8ClampedArray([20, 24, 40, 255, 255, 240, 200, 255]);
    keepLights(p);
    expect(p[3]).toBe(0);
    expect(p[7]).toBe(255);
  });

  it('lights the lamps by night only', () => {
    expect(LOOKS.day.lamps + LOOKS.day.stars + LOOKS.day.cities).toBe(0);
    expect(LOOKS.night.lamps).toBeGreaterThan(LOOKS.dusk.lamps);
  });

  it('names the authors of the pictures', () => {
    const credits = JSON.stringify(mapStyle().sources);
    for (const name of ['VersaTiles', 'Mapterhorn', 'NASA GIBS']) expect(credits).toContain(name);
  });
});

describe('corridor volumes', () => {
  it('stands each corridor between its floor and its lid, counted from the airport', () => {
    const corridor = { id: 'ALFA 1A', kind: 'SID', runway: '27', lengthNm: 1, axis: [[50, 4], [50, 4.02]], ring: [[50.01, 4], [50.01, 4.02], [49.99, 4.02], [49.99, 4]], lowFt: [0, 100], highFt: [5000, 5000] } as RouteCorridor;
    const g = volumeGeometry(corridor, (lat, lon) => [(lon - 4) * 1000, (lat - 50) * 1000], 180);
    const at = g.getAttribute('position'), heights = new Set(Array.from({ length: at.count }, (_, i) => Math.round(at.getZ(i) * 100) / 100));
    expect([...heights].sort((a, b) => a - b)).toEqual([180, 210.48, 1704]);
    expect(at.count).toBe(4 * 4 + 2 * 4);          // four faces of two places, two ends
    expect(g.getIndex()!.count).toBe(6 * 6);
    const xs = Array.from({ length: at.count }, (_, i) => at.getX(i)), ys = Array.from({ length: at.count }, (_, i) => at.getY(i));
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].map(v => Math.round(v))).toEqual([0, 20, -10, 10]);
  });
});

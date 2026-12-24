import { HttpErrorResponse } from '@angular/common/http';
import { Subject as Rx, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoiseTimeline } from '../../../core/models/traffic.models';
import { ApiService } from '../../../core/services/api.service';
import { CameraRig, FOV, Shot, Subject, View } from './camera-rig';
import { ListeningPlace, findAddresses } from './listening-place';

const plane: Subject = { x: 1000, y: 2000, z: 600, heading: Math.PI / 2, pitch: 0.05, onGround: false };   // to the east
const view = (more: Partial<View> = {}): View => ({ now: 0, dt: 1 / 60, plane, home: { x: 0, y: -3000, z: 150 }, heard: plane, ground: () => 180, ...more });
const elsewhere: Shot = { eye: [0, 0, 9000], target: [0, 1, 0], fov: FOV };
const length = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]));

describe('cameras', () => {
  it('goes to a new view without a jump, and arrives', () => {
    const rig = new CameraRig();
    rig.use('follow', elsewhere, 100);
    expect(length(rig.shot(view({ now: 100 }))!.eye, elsewhere.eye)).toBeLessThan(1);
    const half = rig.shot(view({ now: 100.9 }))!.eye[2];
    expect(half).toBeGreaterThan(700);
    expect(half).toBeLessThan(8900);
    expect(length(rig.shot(view({ now: 102 }))!.eye, [plane.x, plane.y, plane.z])).toBeCloseTo(260, 0);
  });

  it('does not travel nor turn for people who want less movement', () => {
    const rig = new CameraRig(true);
    rig.use('airport', elsewhere, 0);
    const first = rig.shot(view())!;
    expect(first.eye[2]).toBe(1140);
    expect(rig.shot(view({ now: 60 }))).toEqual(first);
  });

  it('follows from behind, turns with the mouse and stays above the ground', () => {
    const rig = new CameraRig();
    rig.use('follow', null, 0);
    const eye = rig.shot(view())!.eye;
    expect(eye[0]).toBeLessThan(plane.x - 200);
    expect(eye[1]).toBeCloseTo(plane.y, 0);
    expect(rig.turn(100, -5000)).toBe(true);
    rig.restart();
    expect(rig.shot(view({ ground: () => 700 }))!.eye[2]).toBeGreaterThanOrEqual(712);
    expect(rig.closer(1e6)).toBe(true);
    rig.restart();
    expect(length(rig.shot(view({ ground: () => 0 }))!.eye, [plane.x, plane.y, plane.z])).toBeCloseTo(4000, -1);
  });

  it('sees from the cockpit what is ahead', () => {
    const rig = new CameraRig();
    rig.use('cockpit', null, 0);
    const { eye, target } = rig.shot(view())!;
    expect(target[0] - eye[0]).toBeCloseTo(900, 0);
    expect(target[2]).toBeLessThan(eye[2]);
    expect(rig.turn(10, 10)).toBe(false);
  });

  it('looks up from a station to what is heard, and to the airport when nothing is', () => {
    const rig = new CameraRig();
    rig.use('ground', null, 0);
    const { eye, target } = rig.shot(view())!;
    expect(eye).toEqual([0, -3000, 187]);   // the ground there is higher than said: never below it
    expect(Math.atan2(target[0], target[1] + 3000)).toBeCloseTo(Math.atan2(1000, 5000), 3);
    expect(target[2]).toBeGreaterThan(eye[2] - 60);
    rig.restart();
    expect(rig.shot(view({ heard: null }))!.target[0]).toBeCloseTo(0, 3);
  });

  it('has nothing to show without its aircraft or its place', () => {
    const rig = new CameraRig();
    rig.use('follow', null, 0);
    expect(rig.shot(view({ plane: null }))).toBeNull();
    rig.use('ground', null, 0);
    expect(rig.shot(view({ home: null }))).toBeNull();
    rig.use('free', null, 0);
    expect(rig.shot(view())).toBeNull();
  });
});

describe('listening at an address', () => {
  const START = 1_800_000_000 - 1_800_000_000 % 600;
  const part  = (start: number, level: number | null): NoiseTimeline => ({ startUtc: new Date(start * 1000).toISOString(), known: [true],
    points: [{ pointId: 'place', total_dB: Array(600).fill(level), aircraft: [{ icao24: 'a', callsign: 'A', first: 0, lp_dB: Array(600).fill(level), distance_m: Array(600).fill(900) }] }] }) as unknown as NoiseTimeline;
  const place = (answer: (...a: unknown[]) => unknown) => {
    const get = vi.fn(answer);
    return { get, place: new ListeningPlace({ getHistoryNoiseAt: get } as unknown as ApiService, { name: 'Home', town: '', lat: 50.4, lon: 4.4 }) };
  };
  afterEach(() => vi.unstubAllGlobals());

  it('gives the level that the server computed, and asks the next part before it is needed', () => {
    const { get, place: p } = place((_la, _lo, start) => of(part(start as number, 62)));
    p.at(START + 5, 1);
    expect(p.at(START + 5, 1)!.lpTotal_dB).toBe(62);
    expect(get).toHaveBeenCalledTimes(1);
    p.at(START + 590, 1);
    expect(get.mock.calls.map(c => c[2])).toEqual([START, START + 600]);
  });

  it('says nothing when the level is not known: neither while it loads, nor without data', () => {
    const waiting = place(() => new Rx());
    expect(waiting.place.at(START, 1)).toBeNull();
    waiting.place.at(START + 1, 1);
    expect(waiting.get).toHaveBeenCalledTimes(1);
    const empty = place(() => of(null));
    empty.place.at(START, 1);
    expect(empty.place.at(START, 1)).toBeNull();
    const quiet = place((_la, _lo, start) => of(part(start as number, null)));
    quiet.place.at(START, 1);
    expect(quiet.place.at(START, 1)).toBeNull();
  });

  it('waits after a failure instead of asking at each image', () => {
    const { get, place: p } = place(() => throwError(() => new HttpErrorResponse({ status: 429 })));
    for (let i = 0; i < 50; i++) p.at(START + i, 1);
    expect(get).toHaveBeenCalledTimes(1);
    expect(p.error()).not.toBeNull();
  });

  it('searches near the airport only, and rounds the place', async () => {
    const ask = vi.fn(async (_url: string) => ({ ok: true, json: async () => [{ display_name: 'Rue X, Gosselies', lat: '50.4612345', lon: '4.4398765', address: { road: 'Rue X', town: 'Gosselies' } }] }));
    vi.stubGlobal('fetch', ask);
    expect(await findAddresses('rue x', { lat: 50.46, lon: 4.45 })).toEqual([{ name: 'Rue X', town: 'Gosselies', lat: 50.4612, lon: 4.4399 }]);
    const asked = new URL(ask.mock.calls[0][0]);
    expect(asked.searchParams.get('bounded')).toBe('1');
    expect(asked.searchParams.get('viewbox')).toBe('3.822,50.860,5.078,50.060');
  });
});

import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiService } from '../../../core/services/api.service';
import { HistoryPoint, HistoryTrack } from '../../../core/models/history.models';
import { ReplayService, closestTime, nextShown, stateAt } from './replay.service';
import { TrackHistoryService } from './track-history.service';

/** East at 200 kt on the parallel 50, at 1000 m. */
const PER_S = 200 * 0.514444 / 111_195 / Math.cos(50 * Math.PI / 180);
const at = (s: number, extra: Partial<Record<number, number | null>> = {}): HistoryPoint =>
  Object.assign([s, 50, 4 + s * PER_S, 3281, null, 200, 90, 0, 1000], extra) as HistoryPoint;
const flight = (id: string, startUtc: number, points: HistoryPoint[]): HistoryTrack => ({
  id, icao24: id, callsign: id, aircraftType: null, registration: null, traffic: 'NarrowBody', kind: 'Overflight',
  startUtc, endUtc: startUtc + points[points.length - 1][0], minHeightM: 0, before: [], after: [], points,
});

describe('where the record places an aircraft', () => {
  const track = flight('a', 1000, [at(0), at(3), at(13, { 8: 1200, 6: 90 }), at(100), at(103)]);

  it('is each position at its own time', () => {
    for (const p of track.points) {
      const state = stateAt(track, 1000 + p[0])!;
      expect(state.lat).toBeCloseTo(p[1], 9);
      expect(state.lon).toBeCloseTo(p[2], 9);
      expect(state.baroAltitude).toBe(p[8]);
    }
  });

  it('is on the way between two positions', () => {
    const state = stateAt(track, 1008)!;
    expect(state.lon).toBeCloseTo(4 + 8 * PER_S, 6);
    expect(state.baroAltitude).toBe(1100);
    expect(state.velocity).toBeCloseTo(102.9, 1);
    expect(state.heading).toBeCloseTo(90, 6);
  });

  it('is unknown before, after and in a long gap', () => {
    expect(stateAt(track, 999)).toBeNull();
    expect(stateAt(track, 1050)).toBeNull();
    expect(stateAt(track, 1104)).toBeNull();
  });

  it('tells when the track was rebuilt from fewer positions', () => {
    expect(stateAt({ ...track, rebuilt: true }, 1003)).toMatchObject({ rebuilt: true, estimated: false });
    expect(stateAt(track, 1003)!.rebuilt).toBeFalsy();
  });

  it('goes on to the runway, and says that this part is estimated', () => {
    const landing = { ...flight('e', 1000, [at(0), at(10)]), before: [at(-10, { 8: 187 })], after: [at(20, { 8: 600 }), at(30, { 8: 187 })] };
    expect(stateAt(landing, 1005)!.estimated).toBe(false);
    expect(stateAt(landing, 1025)).toMatchObject({ estimated: true, baroAltitude: 393.5 });
    expect(stateAt(landing, 995)!.estimated).toBe(true);
    expect(stateAt(landing, 1031)).toBeNull();
  });

  it('is on the ground before the takeoff and after the landing', () => {
    const ground = { ...flight('g', 1000, [at(0), at(10)]), before: [at(-20), at(-10)], after: [at(20), at(30)], takeoffS: -10, landingS: 20 };
    expect([985, 995, 1005, 1015, 1025].map(utc => stateAt(ground, utc)!.onGround)).toEqual([true, false, false, false, true]);
  });

  it('turns by the short side of north', () => {
    const turn = flight('t', 0, [at(0, { 6: 350 }), at(4, { 6: 10 })]);
    const heading = stateAt(turn, 2)!.heading;
    expect(Math.min(heading, 360 - heading)).toBeLessThan(0.001);
  });

  it('follows a straight line without speeds', () => {
    const line = flight('l', 0, [at(0, { 5: null, 6: null }), at(10, { 5: null, 6: null })]);
    expect(stateAt(line, 5)!.lon).toBeCloseTo(4 + 5 * PER_S, 9);
    expect(stateAt(line, 5)!.heading).toBeCloseTo(90, 1);
  });
});

describe('the replay', () => {
  let clock = 0;
  let replay: ReplayService;
  let history: TrackHistoryService;

  beforeEach(() => {
    clock = 5000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    TestBed.configureTestingModule({ providers: [{ provide: ApiService, useValue: {} }] });
    replay  = TestBed.inject(ReplayService);
    history = TestBed.inject(TrackHistoryService);
    history.tracks.set([flight('a', 1000, [at(0), at(50), at(100)]), flight('b', 1080, [at(0), at(50), at(100)]), flight('c', 3000, [at(0), at(60)])]);
    history.range.set({ from: 0, to: 4000 });
  });
  afterEach(() => vi.restoreAllMocks());

  it('starts at the first flight, or where it is asked', () => {
    replay.begin();
    expect(replay.now()).toBe(1002);
    replay.ask(1090, 'b');
    replay.begin();
    expect(replay.frame().map(s => s.icao24)).toEqual(['a', 'b']);
    expect(replay.takeSelection('a')).toBe(false);
    expect(replay.takeSelection('b')).toBe(true);
    expect(replay.takeSelection('b')).toBe(false);
    replay.ask(99_999);
    replay.begin();
    expect(replay.now()).toBe(1002);
  });

  it('places the aircraft at the same point at every speed', () => {
    for (const speed of [0.5, 1, 2, 5, 10, 30, 60]) {
      replay.ask(1000);
      replay.begin();
      replay.setSpeed(speed);
      clock += 40_000 / speed;                          // 40 s of the record
      expect(replay.now()).toBeCloseTo(1040, 6);
      expect(replay.frame()[0].lon).toBeCloseTo(4 + 40 * PER_S, 6);
    }
  });

  it('keeps the time when the speed changes or when it is paused', () => {
    replay.begin();
    clock += 10_000;
    replay.setSpeed(60);
    expect(replay.now()).toBeCloseTo(1012, 6);
    replay.pause();
    clock += 60_000;
    expect(replay.now()).toBeCloseTo(1012, 6);
    replay.play();
    clock += 1_000;
    expect(replay.now()).toBeCloseTo(1072, 6);
  });

  it('shows smoothed lines, or the positions as received', () => {
    const zigzag = flight('z', 1000, [0, 1, 2, 3, 4, 5, 6].map(i => at(i * 4, { 1: 50 + (i % 2 ? 1 : -1) * 0.0005 })));
    history.tracks.set([zigzag]);
    replay.ask(1012);
    replay.begin();
    replay.pause();
    expect(Math.abs(replay.frame()[0].lat - 50)).toBeLessThan(0.0002);
    expect(replay.frame()[0].trackTier).toBe('smoothInterpolated');
    history.smooth.set(false);
    expect(replay.frame()[0].lat).toBeCloseTo(50.0005, 9);
    expect(replay.now()).toBe(1012);
  });

  it('shows an aircraft once when the estimated ends of two of its flights overlap', () => {
    const first  = { ...flight('x', 1000, [at(0), at(10)]), after: [at(200)] };
    const second = { ...flight('x', 1100, [at(0), at(50)]), before: [at(-60)] };
    history.tracks.set([first, second]);
    replay.ask(1060);
    replay.begin();
    expect(replay.frame().length).toBe(1);
    replay.seek(1120);
    expect(replay.frame().map(s => s.estimated)).toEqual([false]);
  });

  it('stops at the end, then starts again', () => {
    replay.ask(3990);
    replay.begin();
    clock += 20_000;
    replay.frame();
    expect(replay.playing()).toBe(false);
    expect(replay.now()).toBe(4000);
    replay.play();
    expect(replay.now()).toBe(0);
  });

  it('goes from one flight to the next and back', () => {
    replay.begin();
    replay.pause();
    replay.toFlight(1);
    expect(replay.now()).toBe(1082);
    replay.toFlight(1);
    expect(replay.now()).toBe(3002);
    replay.toFlight(1);
    expect(replay.now()).toBe(3002);
    replay.toFlight(-1);
    expect(replay.now()).toBe(1082);
  });

  it('has trails of 90 s of the record, also after a jump back', () => {
    replay.begin();
    replay.pause();
    replay.seek(1099);
    const [a] = replay.frame();
    expect(replay.trail(a).map(p => p.recordedAtMs / 1000)).toEqual([1050, 1099]);
    replay.seek(1010);
    expect(replay.trail(replay.frame()[0]).length).toBe(2);
  });
});

describe('the point of a flight closest to a place', () => {
  const track = flight('a', 1000, [at(0), at(10), at(20)]);

  it('is between two positions, at the time the aircraft was there', () => {
    const utc = closestTime(track, 50.01, 4 + 14 * PER_S)!;
    expect(utc).toBeCloseTo(1014, 6);
    expect(stateAt(track, utc)!.lon).toBeCloseTo(4 + 14 * PER_S, 6);
  });

  it('is an end of the record for a place beyond it', () => {
    expect(closestTime(track, 50, 3)).toBe(1000);
    expect(closestTime(track, 50, 6)).toBe(1020);
  });

  it('is unknown without any position', () => {
    expect(closestTime({ ...track, points: [] }, 50, 4)).toBeNull();
  });
});

describe('the next aircraft on the map', () => {
  const tracks = [flight('a', 1000, [at(0), at(10), at(200), at(210)]), flight('b', 1500, [at(0), at(10)])];

  it('is the next flight that comes in', () => {
    expect(nextShown(tracks, 500)).toBe(1000);
    expect(nextShown(tracks, 1300)).toBe(1500);
  });

  it('is a flight that is back after a long gap in its record', () => {
    expect(nextShown(tracks, 1050)).toBe(1200);
  });

  it('counts the estimated start of a flight', () => {
    expect(nextShown([{ ...tracks[1], before: [at(-30)] }], 1300)).toBe(1470);
  });

  it('is none after the last flight', () => {
    expect(nextShown(tracks, 1600)).toBeNull();
  });
});

describe('a replay of some flights only, and the empty times', () => {
  let clock = 0;
  let replay: ReplayService;
  let history: TrackHistoryService;

  beforeEach(() => {
    clock = 5000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    TestBed.configureTestingModule({ providers: [{ provide: ApiService, useValue: {} }] });
    replay  = TestBed.inject(ReplayService);
    history = TestBed.inject(TrackHistoryService);
    history.tracks.set([flight('a', 1000, [at(0), at(50), at(100)]), flight('b', 1080, [at(0), at(50), at(100)]), flight('c', 3000, [at(0), at(60)])]);
    history.range.set({ from: 0, to: 4000 });
  });
  afterEach(() => vi.restoreAllMocks());

  it('plays every flight when none is chosen', () => {
    expect(replay.chosen()).toBe(false);
    expect(replay.flights().map(t => t.id)).toEqual(['a', 'b', 'c']);
  });

  it('plays the chosen flights and nothing else', () => {
    replay.only.set(new Set(['b', 'c']));
    expect(replay.chosen()).toBe(true);
    replay.begin();
    expect(replay.now()).toBe(1082);                       // the first chosen flight, not the first of the day
    replay.seek(1090);
    expect(replay.frame().map(s => s.icao24)).toEqual(['b']);
    replay.toFlight(1);
    expect(replay.now()).toBe(3002);
    expect(replay.plays('B', 1090)).toBe(true);
    expect(replay.plays('a', 1090)).toBe(false);
    expect(replay.plays('b', 2000)).toBe(false);
  });

  it('plays all of them again for a choice made on another day, and after the replay is closed', () => {
    replay.only.set(new Set(['x']));
    expect(replay.chosen()).toBe(false);
    expect(replay.flights()).toHaveLength(3);
    replay.only.set(new Set(['a']));
    replay.stop();
    expect(replay.only()).toBeNull();
  });

  it('skips a time without any aircraft while it plays', () => {
    replay.ask(1170);
    replay.begin();
    clock += 20_000;                                       // 1190: b left 10 s ago, c comes at 3000
    expect(replay.frame().map(s => s.icao24)).toEqual(['c']);
    expect(replay.now()).toBeCloseTo(3000, 6);
    expect(replay.skipped()).toEqual({ from: 1190, to: 3000 });
    expect(replay.playing()).toBe(true);
  });

  it('goes to the end after the last flight', () => {
    replay.ask(3050);
    replay.begin();
    clock += 20_000;
    expect(replay.frame()).toEqual([]);
    expect(replay.now()).toBe(4000);
    expect(replay.playing()).toBe(false);
  });

  it('stays where the user put it while it is paused, or when asked not to skip', () => {
    replay.ask(2000, null, false);
    replay.begin();
    expect(replay.frame()).toEqual([]);
    expect(replay.now()).toBe(2000);
    replay.skipEmpty.set(false);
    replay.play();
    clock += 1000;
    expect(replay.frame()).toEqual([]);
    expect(replay.now()).toBeCloseTo(2001, 6);
  });

  it('plays a short time without aircraft instead of skipping it', () => {
    history.tracks.set([flight('a', 1000, [at(0), at(10)]), flight('b', 1012, [at(0), at(10)])]);
    replay.ask(1009);
    replay.begin();
    clock += 2000;                                         // 1011: one second before b
    expect(replay.frame()).toEqual([]);
    expect(replay.now()).toBeCloseTo(1011, 6);
  });
});

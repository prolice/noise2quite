import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Observable, Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NoiseTimeline } from '../../../core/models/traffic.models';
import { ApiService } from '../../../core/services/api.service';
import { NoiseTickService } from './noise-tick.service';
import { ReplayNoiseService } from './replay-noise.service';
import { ReplayService } from './replay.service';
import { TrackHistoryService } from './track-history.service';
import { TrafficOrchestrationService } from './traffic-orchestration.service';

/** Level: 40 + minutes since 0, during 10 minutes. */
const part = (from: number): NoiseTimeline => ({
  startUtc: new Date(from * 1000).toISOString(), known: Array(600).fill(true),
  points: [{ pointId: 'p1', total_dB: Array.from({ length: 600 }, (_, s) => 40 + Math.floor((from + s) / 60)),
             aircraft: [{ icao24: 'aaa', callsign: 'A1', first: 0, lp_dB: Array(600).fill(50), distance_m: Array(600).fill(900) }] }],
});

describe('ReplayNoiseService', () => {
  const shown = signal(0), speed = signal(1), chosen = signal(false), flights = signal<unknown[]>([]);
  let answer: (from: number) => Observable<NoiseTimeline | null>;
  let asked: number[], service: ReplayNoiseService, tick: NoiseTickService;
  const go = (utc: number, wait = 200) => { shown.set(utc); TestBed.tick(); vi.advanceTimersByTime(wait); TestBed.tick(); };
  const level = () => { const p = tick.getLatest('p1'); return p?.hasData ? p.lpTotal_dB : null; };

  beforeEach(() => {
    vi.useFakeTimers();
    shown.set(0); speed.set(1); chosen.set(false); asked = []; answer = from => of(part(from));
    TestBed.configureTestingModule({ providers: [
      { provide: ApiService, useValue: { getHistoryNoise: (from: number) => { asked.push(from); return answer(from); } } },
      { provide: TrackHistoryService, useValue: { range: signal({ from: 0, to: 7200 }) } },
      { provide: ReplayService, useValue: { shown, speed, chosen, flights, now: () => shown(), plays: (icao24: string) => icao24 === 'bbb' } },
      { provide: TrafficOrchestrationService, useValue: { view$: of(null), displayTimeMs: () => 0 } },
    ] });
    service = TestBed.inject(ReplayNoiseService); tick = TestBed.inject(NoiseTickService);
    service.start();
  });
  afterEach(() => { service.stop(); vi.useRealTimers(); });

  it('shows the level and the aircraft of the second shown', () => {
    go(130);
    expect(level()).toBe(42);
    expect(tick.getLatest('p1')!.contributions[0].callsign).toBe('A1');
    go(425);
    expect(level()).toBe(47);
    expect(asked).toEqual([0]);
  });

  it('loads further ahead at a higher speed, and not after the end', () => {
    go(100); expect(asked).toEqual([0]);
    speed.set(60); go(101); expect(asked).toEqual([0, 600, 1200]);
    go(7150); expect(asked).toEqual([0, 600, 1200, 6600]);
  });

  it('asks again once the points have changed', () => {
    go(130);
    service.reload();
    go(130);
    expect(asked).toEqual([0, 0]);
    expect(level()).toBe(42);
  });

  it('asks nothing while the slider moves', () => {
    go(100);
    for (let s = 700; s < 6100; s += 200) go(s, 40);
    expect(asked).toEqual([0]);
    vi.advanceTimersByTime(200);
    expect(asked).toEqual([0, 5400]);
  });

  it('leaves out the aircraft that are not played', () => {
    go(130);
    expect(level()).toBe(42);
    chosen.set(true); flights.set([1]);
    go(131);
    expect(level()).toBeNull();                            // only aaa is heard there, and it is not played
  });

  it('never keeps the level of another moment', () => {
    go(130);
    answer = () => new Subject<NoiseTimeline>();
    go(3000);
    expect(level()).toBeNull();
    go(130);
    expect(level()).toBe(42);
  });

  it('has no level without traffic data', () => {
    go(130);
    answer = () => of(null);
    go(1300);
    expect(level()).toBeNull();
    expect(service.error()).toBeNull();
  });

  it('says when it fails, and tries again', () => {
    answer = () => throwError(() => new Error('offline'));
    go(10); go(11);
    expect(asked).toEqual([0]);
    expect(service.error()).toContain('could not be loaded');
    answer = from => of(part(from));
    vi.advanceTimersByTime(10_000);
    go(12);
    expect(service.error()).toBeNull();
    expect(level()).toBe(40);
  });
});

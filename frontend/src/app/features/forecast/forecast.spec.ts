import { ɵresolveComponentResources as resolveResources } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { readFile } from 'node:fs/promises';
import { of, throwError } from 'rxjs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ForecastCell, ForecastDay, NoiseForecast } from '../../core/models/forecast.models';
import { ApiService } from '../../core/services/api.service';
import { gustsOf, planesOf, skyOf, towardsWest } from './forecast-scene.component';
import { ForecastComponent } from './forecast.component';

const cell = (over: Partial<ForecastCell> = {}): ForecastCell => ({ passes: 18, takeoffs: 17, landings: 1, level: 'Busy', kind: 'departures', heard: null, heardLevel: null, ...over });
const day  = (date: string, a: ForecastCell, b = cell({ passes: 2, level: 'Calm', kind: null }), rebuilt = false): ForecastDay =>
  ({ date, rebuilt, blockHours: 3, blocks: [{ hour: 6, windFromDeg: 230, windKt: 10, runway: '24' }], stations: { F1: [a], F2: [b] } });
const forecast: NoiseForecast = {
  airport: 'EBCI', timezone: 'Europe/Brussels', madeUtc: 0, bulletinUtc: Date.parse('2026-12-30T17:00:00Z') / 1000, blockHours: 3, calmBelow: 5, busyFrom: 15, learnedDays: 28, runway: { name: '06', other: '24', bearing: 65, lat: 50.46, lon: 4.45 },
  stations: [{ id: 'F1', name: 'North', lat: 0, lon: 0 }, { id: 'F2', name: 'South', lat: 0, lon: 0 }],
  days: [day('2026-12-30', cell()), { ...day('2026-12-31', cell({ passes: null, level: null, kind: null })), blocks: [{ hour: 6, windFromDeg: null, windKt: null, runway: null }] }],
  past: [day('2026-12-29', cell({ heard: 9, heardLevel: 'Medium' }), cell({ heard: null }), true)],
  score: { days: 21, checks: 2016, right: 0.684, opposite: 0.012, fromHour: 6 },
};

describe('noise forecast', () => {
  beforeAll(() => resolveResources(url => url.endsWith('.scss') ? Promise.resolve('') : readFile(`src/app/features/forecast/${url}`, 'utf8')));
  afterEach(() => localStorage.clear());

  function open(answer: unknown = of(forecast)) {
    TestBed.configureTestingModule({ imports: [ForecastComponent], providers: [provideRouter([]), { provide: ApiService, useValue: { getForecast: () => answer } }] });
    const page = TestBed.createComponent(ForecastComponent);
    return { it: page.componentInstance, text: () => { page.detectChanges(); return (page.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' '); } };
  }

  it('says today first, with the level, the kind of aircraft, the wind, and how reliable it is', () => {
    const said = open().text();
    for (const part of ['68 times out of 100', '1 times out of 100', '06:00 – 09:00', 'Busy', 'about 18 aircraft, mostly takeoffs', 'wind from 230°, 19 km/h · runway 24', '(TAF) of 18:00']) expect(said).toContain(part);
    expect(said).not.toContain('heard:');
  });

  it('keeps the station chosen', () => {
    open().it.choose('F2');
    TestBed.resetTestingModule();
    expect(open().text()).toContain('about 2 aircraft');
  });

  it('puts what was heard beside a past forecast, and says when it is not known', () => {
    const { it: page, text } = open();
    page.store.show('2026-12-29');
    expect(text()).toContain('heard: 9 (Medium)');
    expect(text()).toContain('Forecast made again afterwards');
    page.choose('F2');
    expect(text()).toContain('heard: data missing');
  });

  it('does not invent what it does not know', () => {
    const { it: page, text } = open();
    page.store.show('2026-12-31');
    expect(text()).toContain('Not known: this runway direction');
    expect(text()).toContain('wind not forecast yet');
  });

  it('plays the hours, then the next day, and stops', () => {
    vi.useFakeTimers();
    const { it: page } = open();
    page.store.go(0);
    page.store.play();
    vi.advanceTimersByTime(1_800);
    expect(page.day()!.date).toBe('2026-12-31');
    vi.advanceTimersByTime(1_800);
    expect(page.store.playing()).toBe(false);
    vi.useRealTimers();
  });

  it('draws as many aircraft as expected, against the wind, in the light of the hour', () => {
    const block = forecast.days[0].blocks[0], east = { hour: 12, windFromDeg: 60, windKt: 10, runway: '06' };
    expect(planesOf(cell(), block).map(p => p.climbs).filter(Boolean)).toHaveLength(17);
    expect(planesOf(cell(), block)).toHaveLength(18);
    expect([towardsWest(block, forecast.runway), gustsOf(block)!.right]).toEqual([true, true]);
    expect([towardsWest(east, forecast.runway), gustsOf(east)!.right]).toEqual([false, false]);
    expect(planesOf(cell(), { ...east, runway: null })).toEqual([]);
    expect(gustsOf({ ...east, windKt: null })).toBeNull();
    expect([skyOf(-20).night, skyOf(40).night]).toEqual([1, 0]);
  });

  it('says when the past is too short', () => expect(open(throwError(() => ({ status: 404 }))).text()).toContain('not enough past days'));
});

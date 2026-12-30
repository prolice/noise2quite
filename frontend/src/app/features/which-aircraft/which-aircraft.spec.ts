import { ɵresolveComponentResources as resolveResources } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { PlaceAnswer, PlaceDay } from '../../core/models/history.models';
import { ApiService } from '../../core/services/api.service';
import { countSky } from './sky-count';
import { momentAt, onSky, skyLine } from './sky-path';
import { WhichAircraftComponent } from './which-aircraft.component';

const utc = (iso: string) => Date.parse(iso) / 1000;
const day = (date: string, overhead: PlaceDay['overhead'], gap = false): PlaceDay =>
  ({ date, fromUtc: 0, toUtc: 0, gaps: gap ? [{ fromUtc: 0, toUtc: 1 }] : [], overhead });

describe('the sky above a place', () => {
  it('adds the days up in the hours of the airport, and leaves the days with missing data out of the average', () => {
    const sky = countSky([
      day('2026-12-22', [{ utc: utc('2026-12-22T22:30:00Z'), kind: 'Arrival', height_m: 499 }, { utc: utc('2026-12-22T11:00:00Z'), kind: 'Departure', height_m: 1500 }]),
      day('2026-12-21', [], true),
      day('2026-12-20', [{ utc: utc('2026-12-20T05:59:00Z'), kind: 'Local', height_m: -3 }]),
    ], 'Europe/Brussels');
    expect(sky).toMatchObject({ total: 3, perDay: 1.5, arrivals: 1, departures: 1, others: 1, night: 2, bands: [2, 0, 0, 1] });
    expect([sky.hours[23], sky.hours[12], sky.hours[6]]).toEqual([1, 1, 1]);
    expect(sky.days.map(d => [d.date, d.whole])).toEqual([['2026-12-20', true], ['2026-12-21', false], ['2026-12-22', true]]);
    expect(countSky([day('2026-12-21', [], true)], 'Europe/Brussels').perDay).toBeNull();
  });
});

describe('the sky seen from a place', () => {
  // From the west to the east, 1 km up, over the place after a minute.
  const path: [number, number, number, number][] = [[0, 50, 4.4, 1000], [60, 50, 4.5, 1000], [120, 50, 4.6, 1000]];
  it('puts what is above in the middle, and the north at the top', () => {
    expect(onSky(0, 0, 10)).toEqual({ x: 0, y: 0 });
    expect(onSky(0, 1000, 1000)).toEqual({ x: 0, y: -.5 });
    expect(onSky(1, 0, 0).x).toBeCloseTo(1);
  });
  it('follows the aircraft between two points, and not beyond what is known', () => {
    expect(momentAt(path, 60, 50, 4.5)).toMatchObject({ distance_m: 1000, elevation: 90, heading: 90 });
    expect(momentAt(path, 30, 50, 4.5)!.sky.x).toBeLessThan(0);
    expect([momentAt(path, -1, 50, 4.5), momentAt(path, 121, 50, 4.5), momentAt([], 0, 50, 4.5)]).toEqual([null, null, null]);
    expect(skyLine(path, 50, 4.5, 100)).toMatch(/^M-\d/);
  });
});

describe('page "Which aircraft was that?"', () => {
  const near  = { name: 'Rue du Test 1', town: '6000 Charleroi', lat: 50.4, lon: 4.4 };
  const plane = { id: '1_a', icao24: '4ca24e', callsign: 'TST1', aircraftType: 'B738', registration: 'EI-ABC', kind: 'Arrival' as const, startUtc: 1, rebuilt: false,
    nearestUtc: utc('2026-12-22T11:30:10Z'), distance_m: 1240, side_m: 900, height_m: 850, overhead: true, estimated: false, lmax_dB: 63.6, loudestUtc: 1, durationSeconds: 40,
    path: [[utc('2026-12-22T11:29:10Z'), 50.4, 4.3, 850], [utc('2026-12-22T11:31:10Z'), 50.4, 4.5, 850]] as [number, number, number, number][] };
  const answer: PlaceAnswer = { airport: 'EBCI', timezone: 'Europe/Brussels', fromUtc: utc('2026-12-22T11:20:00Z'), toUtc: utc('2026-12-22T11:40:00Z'), passLevelDb: 45, gaps: [], missing: 0, aircraft: [plane] };

  beforeAll(() => resolveResources(url => url.endsWith('.scss') ? Promise.resolve('') : readFile(`src/app/features/which-aircraft/${url}`, 'utf8')));

  function open(over: Partial<Record<keyof ApiService, unknown>> = {}) {
    const api = {
      getActiveAirport: () => of({ lat: 50.46, lon: 4.45, timezone: 'Europe/Brussels' }),
      getHistoryDays:   () => of({ days: [{ date: '2026-12-22', recorded: 1 }, { date: '2026-12-21', recorded: 1 }, { date: '2026-12-20', recorded: 0 }] }),
      getPlaceOptions: () => of({ defaultMinutes: 10, maxMinutes: 30, overheadDeg: 48.5, overheadMaxHeightM: 2133.6 }),
      askWhichAircraft: vi.fn(() => of(answer)), askPlaceDay: vi.fn((_: number, __: number, date: string) => of(day(date, []))), ...over,
    };
    TestBed.configureTestingModule({ imports: [WhichAircraftComponent], providers: [provideRouter([]), { provide: ApiService, useValue: api }] });
    const page = TestBed.createComponent(WhichAircraftComponent);
    const text = () => { page.detectChanges(); return (page.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' '); };
    page.componentInstance.choose(near);
    page.componentInstance.time.set('12:30');
    return { it: page.componentInstance, api, text, root: page.nativeElement as HTMLElement };
  }

  it('asks in the time of the airport, and shows the aircraft with a link to the replay', () => {
    const { it: page, api, text, root } = open();
    page.ask();
    expect(api.askWhichAircraft).toHaveBeenCalledWith(50.4, 4.4, utc('2026-12-22T11:30:00Z'), 10);
    const said = text();
    for (const part of ['Most likely', 'TST1', 'B738 · EI-ABC', '12:30:10', '1.2 km', '850 m', '64 dB(A)', 'right overhead']) expect(said).toContain(part);
    expect(root.querySelector<HTMLAnchorElement>('article a')!.href).toContain('mode=replay&t=2026-12-22T12:29&speed=1');
  });

  it('never says that there was no aircraft when data is missing', () => {
    const { it: page, text } = open({ askWhichAircraft: () => of({ ...answer, aircraft: [], gaps: [{ fromUtc: utc('2026-12-22T11:25:00Z'), toUtc: utc('2026-12-22T11:40:00Z') }] }) });
    page.ask();
    expect(text()).toContain('Data missing from 12:25 to 12:40');
    expect(text()).not.toContain('No aircraft recorded');
  });

  it('counts over the days that have data, and says how many failed', () => {
    const { it: page, api, text } = open({ askPlaceDay: vi.fn((_: number, __: number, date: string) => date === '2026-12-21' ? throwError(() => ({ status: 429 })) : of(day(date, []))) });
    page.count(7);
    expect((api.askPlaceDay as ReturnType<typeof vi.fn>).mock.calls.map(c => c[2])).toEqual(['2026-12-21', '2026-12-22']);
    expect(page.done()).toBe(true);
    expect(text()).toContain('1 days could not be read');
    expect(text()).toContain('Too many questions');
  });

  it('forgets the answer about another place', () => {
    const late = new Subject<PlaceAnswer>();
    const { it: page } = open({ askWhichAircraft: () => late });
    page.ask();
    page.choose({ ...near, name: 'Elsewhere' });
    late.next(answer);
    expect(page.answer()).toBeNull();
    expect(page.asking()).toBe(false);
  });
});

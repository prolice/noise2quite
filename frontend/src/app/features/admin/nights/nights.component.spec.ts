import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../../core/auth/auth.service';
import { NightOverview, NightRun, NightRuns, RunRequest } from '../../../core/models/night.models';
import { AirportService } from '../../../core/services/airport.service';
import { AdminService } from '../../../core/services/admin.service';
import { ThemeService } from '../../../core/theme.service';
import { signal, ɵresolveComponentResources as resolveResources } from '@angular/core';
import { readFile } from 'node:fs/promises';
import { AdminNightsComponent } from './nights.component';
import { barsOf, between, dotsOf, dayStateOf, fitOf, lasting, metarOf, periodOf, sector, stepOf, toggled, LDEN_STEPS, agentOf } from './night-figures';

const share = (name: string, flights: number, energy: number) => ({ name, flights, passes: flights, energy, lmax_dB: 70 });
const overview = (missing = true): NightOverview => ({
  airport: 'EBCI', timezone: 'Europe/Brussels', completion: missing ? 0.9 : 1,
  days: [20, 21, 22, 23, 24].map(d => ({ date: `2026-12-${d}`, saved: true, flights: 100, recorded: 1, missing: 0, stations: missing && d === 24 ? 1 : 2, linked: true,
    fromUtc: Date.UTC(2026, 11, d - 1, 23) / 1000, metar: '2'.repeat(48) })),
  stations: ['A', 'B'].map(id => ({ id, name: `Station ${id}`, days: [1, 2, 3, 4, 5].map(i => missing && id === 'B' && i === 5 ? null : { lden_dB: 50 + i, passes: 10 * i }) })),
  links: { days: 5, types: [share('B738', 50, 80), share('A320', 50, 20)], airlines: [], kinds: [], hours: Array.from({ length: 24 }, () => ({ flights: 1, energy: 1 })) },
});
const run = (id: string, over: Partial<NightRun> = {}): NightRun => ({
  id, request: null, startUtc: '2026-12-24T04:30:00Z', endUtc: '2026-12-24T04:41:00Z', seenUtc: '2026-12-24T04:41:00Z', state: 'Done', current: null, planned: 1,
  steps: [{ kind: 'Noise', date: '2026-12-23', state: 'Done', count: 17, seconds: 22, message: null }], lines: null, ...over,
});
const runs = (list: { run: NightRun; cut: boolean }[], waiting: RunRequest[] = []): NightRuns =>
  ({ nowUtc: '2026-12-24T12:00:00Z', nextUtc: '2026-12-25T04:30:00Z', runs: list, waiting, gbSeconds: 330, freeGbSeconds: 100000 });

describe('figures of the nights', () => {
  it('gives a step, a length and a choice of days', () => {
    expect([30, 45, 59.9, 70].map(v => stepOf(v, LDEN_STEPS))).toEqual([0, 1, 3, 5]);
    expect([5, 61, 3700].map(lasting)).toEqual(['5 s', '1 min 01 s', '1 h 01 min']);
    expect([between([0, 1, 2, 3], 3, 1), between(['A', 'B'], 'gone', 'B')]).toEqual([[1, 2, 3], ['B']]);
    expect([toggled(null, [1]), toggled([1, 2], [1]), toggled([1], [1]), toggled([1], [1, 2])]).toEqual([[1], [2], null, [1, 2]]);
    expect(periodOf(['2026-12-31', '2027-01-01'])).toEqual({ from: '2026-12-31', to: '2027-01-01' });
    expect(periodOf(['2027-01-01', '2026-12-30'])).toEqual({ from: '2026-12-30', to: '2027-01-01', days: ['2026-12-30', '2027-01-01'] });
  });

  it('correlates passes and level, without the days that lack a station', () => {
    expect(dotsOf(overview(), null)).toHaveLength(4);
    expect(fitOf(dotsOf(overview(), null))).toBeNull();
    const fit = fitOf(dotsOf(overview(), 'A'))!;
    expect(fit.r).toBeCloseTo(1); expect(fit.slope).toBeCloseTo(0.1);
  });

  it('tells at the time of the airport which half hours lack a report', () => {
    const m = metarOf({ fromUtc: Date.UTC(2026, 11, 21, 23) / 1000, metar: '0012' + '2'.repeat(44) }, 'Europe/Brussels');
    expect([m.expected, m.received, m.whole]).toEqual([48, 46, 45]);
    expect(m.gaps.map(g => [g.kind, g.from, g.to])).toEqual([['none', '00:00', '01:00'], ['part', '01:00', '01:30']]);
    // The night when clocks go back has 25 hours.
    expect(metarOf({ fromUtc: Date.UTC(2026, 9, 24, 22) / 1000, metar: '2'.repeat(50) }, 'Europe/Brussels').slots.at(-1)).toEqual({ state: '2', from: '23:30', to: '00:00' });
  });

  it('tells what a run may bring back from what is lost for good', () => {
    const day = overview().days[0], whole = { expected: 48, whole: 48 };
    const state = (over: object, metar = whole) => { const d = dayStateOf({ ...day, ...over }, 2, metar); return [d.ok, d.fix, d.says[0].state]; };
    expect(state({})).toEqual([true, null, 'ok']);
    expect(state({ missing: 3, rebuilt: null })).toEqual([false, 'read', 'bad']);
    expect(state({ missing: 3, rebuilt: 5 })).toEqual([false, null, 'part']);
    expect(state({ stations: 1 })).toEqual([false, 'catch', 'ok']);
    expect(state({}, { expected: 48, whole: 47 })).toEqual([false, 'read', 'ok']);
    expect(sector(10, 20, 0, 0.25)).toBe('M200.00 190.00L200.00 180.00A20 20 0 0 1 220.00 200.00L210.00 200.00A10 10 0 0 0 200.00 190.00Z');
  });

  it('puts the small shares together', () => {
    const bars = barsOf([share('a', 1, 5), share('b', 1, 3), share('c', 1, 1), share('d', 1, 1)], 3);
    expect(bars.map(b => b.name)).toEqual(['a', 'b', '2 others']);
    expect(bars[2].noise).toBeCloseTo(0.2); expect(bars.reduce((s, b) => s + b.traffic, 0)).toBeCloseTo(1);
  });
});

describe('AdminNightsComponent', () => {
  let api: Record<'getNights' | 'getNightRuns' | 'getNightRun' | 'askNightRun', ReturnType<typeof vi.fn>>;
  let allowed = true;
  const make = (tab: Parameters<AdminNightsComponent['go']>[0] = 'overview') => {
    const f = TestBed.createComponent(AdminNightsComponent); f.componentInstance.go(tab); f.detectChanges(); return f;
  };
  const button = (f: ReturnType<typeof make>, text: string) =>
    [...(f.nativeElement as HTMLElement).querySelectorAll('button')].find(b => b.textContent!.includes(text))!;

  beforeAll(() => resolveResources(url => url.endsWith('.html') ? readFile(`src/app/features/admin/nights/${url}`, 'utf8') : Promise.resolve('')));
  beforeEach(() => {
    vi.useFakeTimers(); allowed = true;
    api = { getNights: vi.fn(() => of(overview())), getAirportStates: vi.fn(() => of([])), getNightRuns: vi.fn(() => of(runs([{ run: run('1'), cut: false }]))), getNightRun: vi.fn(() => of(run('1', { lines: [{ utc: '2026-12-24T04:30:00Z', level: 'Information', text: 'hello' }] }))), askNightRun: vi.fn(() => of(undefined)) };
    TestBed.configureTestingModule({ imports: [AdminNightsComponent], providers: [provideRouter([]), { provide: AirportService, useValue: { active: () => ({ icao: 'EBCI', city: 'Charleroi' }) } }, { provide: AdminService, useValue: api },
      { provide: AuthService, useValue: { hasPermission: () => allowed } }, { provide: ThemeService, useValue: { theme: signal('light'), toggle: vi.fn() } }] });
  });
  afterEach(() => vi.useRealTimers());

  it('says which days lack tracks, and what can be done', () => {
    const text = (f: ReturnType<typeof make>) => (f.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' ');
    expect(text(make())).toContain('Every aircraft seen has its track');
    const o = overview();
    Object.assign(o.days[1], { missing: 21, rebuilt: null });
    Object.assign(o.days[3], { missing: 2, rebuilt: 13 });
    api.getNights.mockReturnValue(of(o));
    const f = make();
    expect(text(f)).toContain('Tracks missing on 2 day(s): 23 aircraft, the most on 21 Dec (21). “Read flights again” rebuilds most of them.');
    expect(text(f)).toContain('13 rebuilt');
    f.componentInstance.go('tracks'); f.detectChanges();
    const states = [...(f.nativeElement as HTMLElement).querySelectorAll('.col__state')];
    expect(states.map(c => c.textContent)).toEqual(['✓', '21', '✓', '2', '✓']);
    expect(f.nativeElement.querySelector('.detail').textContent).toContain('Reading the flights again rebuilds most of them');
    button(f, 'Read this day again').click(); f.detectChanges();
    expect(f.componentInstance.chosen()).toMatchObject({ from: '2026-12-21', all: true, days: 1 });
    expect(text(f)).toContain('21 aircraft without a track');
  });

  it('tells a day late at the source from a day not processed here', () => {
    const text = (f: ReturnType<typeof make>) => (f.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' ');
    const none = (kind: 'NotPublished' | 'Failed' | 'NotRead') => {
      const o = overview(false);
      Object.assign(o.days[4], { saved: false, flights: 0, stations: 0, metar: '0'.repeat(48), lack: { kind, lookedUtc: '2026-12-25T10:30:00Z' } });
      o.stations.forEach(s => s.days[4] = null);
      api.getNights.mockReturnValue(of(o));
      return make();
    };
    let f = none('NotPublished');
    expect(text(f)).toContain('24 December is not published yet by adsb.lol.');
    expect(text(f)).toContain('Everything that is published has been processed.');
    expect(f.componentInstance.tabs()[0].state).toBe('wait');
    expect(button(f, 'Catch up what is missing')).toBeUndefined();
    button(f, 'Look for it again').click();
    expect(api.askNightRun).toHaveBeenCalledWith(expect.objectContaining({ from: '2026-12-24', to: '2026-12-24', onlyMissing: true }));
    f.componentInstance.go('noise'); f.detectChanges();
    expect([f.nativeElement.querySelectorAll('td .cell--wait').length, f.nativeElement.querySelectorAll('td .cell--none').length]).toEqual([2, 0]);

    f = none('Failed');
    expect(text(f)).toContain('reading failed on our side'); expect(text(f)).not.toContain('adsb.lol');
    expect(button(f, 'Catch up what is missing')).toBeDefined();
    f.componentInstance.go('noise'); f.detectChanges();
    expect([f.nativeElement.querySelectorAll('td .cell--wait').length, f.nativeElement.querySelectorAll('td .cell--none').length]).toEqual([0, 2]);
    expect(text(none('NotRead'))).toContain('not processed yet on our side');
  });

  it('shows the gaps and catches up over the period', () => {
    const f = make('noise');
    expect(f.nativeElement.querySelectorAll('td .cell--none')).toHaveLength(1);
    f.componentInstance.go('overview'); f.detectChanges();
    expect(f.nativeElement.textContent).toContain('1 station-day(s) missing');
    button(f, 'Catch up what is missing').click();
    expect(api.askNightRun).toHaveBeenCalledWith({ from: '2026-12-20', to: '2026-12-24', onlyMissing: true });
  });

  it('recomputes the Lden of the cell that is clicked', () => {
    const f = make('noise');
    (f.nativeElement.querySelector('[data-cell="0-1"]') as HTMLElement).click(); f.detectChanges();
    button(f, 'Recompute Lden').click();
    expect(api.askNightRun).toHaveBeenCalledWith({ from: '2026-12-21', to: '2026-12-21', pointIds: ['A'] });
  });

  it('recomputes the days and the stations chosen by their heads, and everything at once', () => {
    const f = make('noise'), el = f.nativeElement as HTMLElement, c = f.componentInstance;
    const day = (i: number) => el.querySelectorAll<HTMLElement>('.grid thead th button')[i + 1], row = (i: number) => el.querySelectorAll<HTMLElement>('.grid tbody th button')[i];
    const on = () => [...el.querySelectorAll('.cell--on')].map(x => x.getAttribute('data-cell'));
    day(0).click(); day(3).click(); f.detectChanges();
    expect(on()).toEqual(['0-0', '0-3', '1-0', '1-3']);
    row(1).click(); f.detectChanges();
    expect(on()).toEqual(['1-0', '1-3']);
    expect([day(0), day(1), row(0), row(1)].map(b => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'true']);
    expect(el.querySelector('.act strong')!.textContent).toBe('B · Station B');
    button(f, 'Recompute Lden').click();
    expect(api.askNightRun).toHaveBeenLastCalledWith({ from: '2026-12-20', to: '2026-12-23', days: ['2026-12-20', '2026-12-23'], pointIds: ['B'] });

    f.detectChanges(); el.querySelector<HTMLElement>('.grid__all')!.click(); f.detectChanges();
    expect(on()).toHaveLength(10);
    expect(el.querySelector('.act')!.textContent).toContain('10 station-day(s)');
    button(f, 'Recompute Lden').click();
    expect(api.askNightRun).toHaveBeenLastCalledWith({ from: '2026-12-20', to: '2026-12-24', pointIds: null });
    // All but one day
    f.detectChanges(); el.querySelector<HTMLElement>('.grid__all')!.click(); day(4).click(); f.detectChanges();
    expect(c.chosen()).toMatchObject({ from: '2026-12-20', to: '2026-12-23', days: 4, all: true, ids: null });
  });

  it('draws over the cells, goes further with Shift, and leaves out the days without flights', () => {
    const o = overview(); Object.assign(o.days[2], { saved: false });
    api.getNights.mockReturnValue(of(o));
    const f = make('noise'), el = f.nativeElement as HTMLElement, c = f.componentInstance;
    const mouse = { pointerType: 'mouse', button: 0, buttons: 1, shiftKey: false } as PointerEvent;
    c.press(1, 'A', mouse); c.over(1, 'A', mouse); expect(c.choice()).toBeNull();
    c.over(3, 'B', mouse); c.released();
    expect(c.choice()).toEqual({ days: [1, 2, 3], stations: ['A', 'B'] });
    vi.advanceTimersByTime(1); f.detectChanges();
    expect(el.querySelector('.act')!.textContent).toContain('1 day(s) without saved flights are left out');
    c.recompute();
    expect(api.askNightRun).toHaveBeenLastCalledWith({ from: '2026-12-21', to: '2026-12-23', days: ['2026-12-21', '2026-12-23'], pointIds: null });
    c.pick(0, 'A'); c.pick(2, 'B', { shiftKey: true } as MouseEvent);
    expect(c.choice()).toEqual({ days: [0, 1, 2], stations: ['A', 'B'] });
    c.clear(); c.pickDay(1); c.pickDay(3, { shiftKey: true } as MouseEvent);
    expect(c.choice()).toEqual({ days: [1, 2, 3], stations: null });
  });

  it('asks twice before it reads the flights again, and never for more than three days', () => {
    const f = make(), c = f.componentInstance;
    c.pickDay(0); f.detectChanges();
    button(f, 'Read flights again').click(); f.detectChanges();
    expect(api.askNightRun).not.toHaveBeenCalled();
    button(f, 'Yes, read them again').click();
    expect(api.askNightRun).toHaveBeenCalledWith({ from: '2026-12-20', to: '2026-12-20', flights: true });
    c.pickStation('A'); c.sure.set(true); c.readAgain();
    expect(api.askNightRun).toHaveBeenCalledTimes(1);
  });

  it('follows a run closely, then reads the figures again', () => {
    const f = make();
    api.getNightRuns.mockReturnValue(of(runs([{ run: run('2', { endUtc: null, state: 'Running' }), cut: false }, { run: run('1'), cut: false }])));
    vi.advanceTimersByTime(30_000); f.detectChanges();
    expect(f.nativeElement.querySelector('.run .term').textContent).toContain('hello');
    expect(button(f, 'Catch up').disabled).toBe(true);
    api.getNightRuns.mockReturnValue(of(runs([{ run: run('2'), cut: false }, { run: run('1'), cut: false }])));
    vi.advanceTimersByTime(2_000); f.detectChanges();
    expect(api.getNights).toHaveBeenCalledTimes(2);
    expect(f.nativeElement.querySelector('.note--good').textContent).toContain('Done in 11 min');
  });

  it('shows the day that lacks the most reports, and chooses the UTC days to read again', () => {
    const o = overview();
    o.days[2].metar = '00' + '2'.repeat(28) + '1' + '2'.repeat(17);        // from midnight in Brussels, 23:00 UTC the day before
    api.getNights.mockReturnValue(of(o));
    const f = make('weather'), card = f.nativeElement.querySelector('.metar') as HTMLElement;
    expect(card.textContent).toContain('2 half hour(s) without a report and 1 with one that lacks a figure, over 1 day(s)');
    expect(card.querySelector('[aria-pressed="true"]')!.getAttribute('aria-label')).toBe('2026-12-22: 45 whole reports of 48');
    expect(card.querySelector('.metar__gaps')!.textContent).toContain('No report 00:00–01:00');
    expect(card.querySelector('h3 a')!.getAttribute('href')).toBe('/map?mode=replay&t=2026-12-22T00:00&speed=10');
    button(f, 'Choose the days').click();
    expect(f.componentInstance.choice()).toEqual({ stations: null, days: [1, 2] });
  });

  it('replays a run that was cut', () => {
    const request: RunRequest = { id: 'r', askedUtc: '', askedBy: 'admin', from: '2026-12-21', to: '2026-12-22', flights: false, pointId: 'A', onlyMissing: false };
    api.getNightRuns.mockReturnValue(of(runs([{ run: run('3', { request, endUtc: null, state: 'Running' }), cut: true }])));
    const f = make('journal');
    button(f, 'Replay').click();
    expect(api.askNightRun).toHaveBeenCalledWith({ from: '2026-12-21', to: '2026-12-22', flights: false, pointIds: ['A'], onlyMissing: false });
  });

  it('only shows to those who may not launch, and says when the agent cannot be reached', () => {
    allowed = false;
    api.getNightRuns.mockReturnValue(throwError(() => ({ error: { detail: 'not yet' } })));
    const f = make();
    expect(button(f, 'Catch up')).toBeUndefined();
    expect(f.nativeElement.textContent).toContain('not yet');
    f.componentInstance.go('noise'); f.detectChanges();
    expect(f.nativeElement.querySelectorAll('td .cell[data-cell]')).toHaveLength(10);
  });

  it('gives in the overview the state of each source, and for a day its replay and its repair', () => {
    const o = overview();
    o.days[1].metar = '0' + '2'.repeat(47);
    api.getNights.mockReturnValue(of(o));
    const f = make(), el = f.nativeElement as HTMLElement;
    expect([...el.querySelectorAll('[role=tab]')].map(b => b.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['Overview⚠ 90 %', 'Tracks✓ complete', 'Weather⚠ 1 day', 'Noise⚠ 1 day', 'Routes…', 'Journal✓ last run', 'Agentversion not known']);
    expect(el.querySelectorAll('.ray')).toHaveLength(5);
    expect(el.querySelector('.day h2')!.textContent).toContain('24 December');
    expect(el.querySelectorAll('.look-at > li')).toHaveLength(2);
    button(f, 'Catch up this day').click();
    expect(api.askNightRun).toHaveBeenCalledWith({ from: '2026-12-24', to: '2026-12-24', onlyMissing: true });
    el.querySelectorAll<SVGElement>('.ray')[1].dispatchEvent(new MouseEvent('click', { bubbles: true })); f.detectChanges();
    expect(el.querySelector('.day a')!.getAttribute('href')).toBe('/map?mode=replay&t=2026-12-21T07:00&speed=10');
    button(f, 'Repair this day').click();
    expect(f.componentInstance.choice()).toEqual({ stations: null, days: [0] });      // 23:00 UTC the day before
    el.querySelector<HTMLElement>('.sources [data-source=weather]')!.click(); f.detectChanges();
    expect(el.querySelector('.metar__day h3')!.textContent).toContain('21 December');
  });
});

describe('The version of the agent', () => {
  const run = (id: number, agent?: string, state = 'Done') => ({ cut: false, run: { id: `${id}`, state, agent, request: null, startUtc: `2026-12-0${id}T04:30:00Z`, steps: [
    { kind: 'Noise', state: 'Done', seconds: id * 10 }, { kind: 'Flights', state: 'Failed', seconds: 5 }] } as never });

  it('is that of its last run', () => {
    const a = agentOf([run(5, '0.6.1-alpha+abcdef0123'), run(4, '0.6.1-alpha+abcdef0123', 'Failed'), run(3)], '0.6.1-alpha');
    expect(a).toMatchObject({ version: '0.6.1-alpha', commit: 'abcdef0', late: false, sinceUtc: '2026-12-04T04:30:00Z', runs: 3, good: 2 });
    expect(a.steps.find(s => s.kind === 'Noise')).toEqual({ kind: 'Noise', count: 3, seconds: 40 });
    expect(a.steps[0].count).toBe(0);
  });

  it('is late when a newer one is written, and not known before 0.6.1', () => {
    expect(agentOf([run(5, '0.6.1-alpha')], '0.7.0-alpha').late).toBe(true);
    expect(agentOf([run(5), run(4, '0.6.1-alpha')])).toMatchObject({ version: null, late: false, sinceUtc: null });
    expect(agentOf([]).version).toBeNull();
  });
});

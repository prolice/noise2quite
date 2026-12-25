import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../../core/auth/auth.service';
import { NightOverview, NightRun, NightRuns, RunRequest } from '../../../core/models/night.models';
import { AdminService } from '../../../core/services/admin.service';
import { ThemeService } from '../../../core/theme.service';
import { signal, ɵresolveComponentResources as resolveResources } from '@angular/core';
import { readFile } from 'node:fs/promises';
import { AdminNightsComponent } from './nights.component';
import { barsOf, dotsOf, extend, fitOf, lasting, metarOf, stepOf, LDEN_STEPS } from './night-figures';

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
    expect(extend(extend(null, 4, 'A'), 2, 'A')).toEqual({ from: 2, to: 4, station: 'A' });
    expect(extend(extend(null, 4, 'A'), 2, 'B')).toEqual({ from: 2, to: 2, station: 'B' });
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

  it('puts the small shares together', () => {
    const bars = barsOf([share('a', 1, 5), share('b', 1, 3), share('c', 1, 1), share('d', 1, 1)], 3);
    expect(bars.map(b => b.name)).toEqual(['a', 'b', '2 others']);
    expect(bars[2].noise).toBeCloseTo(0.2); expect(bars.reduce((s, b) => s + b.traffic, 0)).toBeCloseTo(1);
  });
});

describe('AdminNightsComponent', () => {
  let api: Record<'getNights' | 'getNightRuns' | 'getNightRun' | 'askNightRun', ReturnType<typeof vi.fn>>;
  let allowed = true;
  const make = () => { const f = TestBed.createComponent(AdminNightsComponent); f.detectChanges(); return f; };
  const button = (f: ReturnType<typeof make>, text: string) =>
    [...(f.nativeElement as HTMLElement).querySelectorAll('button')].find(b => b.textContent!.includes(text))!;

  beforeAll(() => resolveResources(url => url.endsWith('.html') ? readFile(`src/app/features/admin/nights/${url}`, 'utf8') : Promise.resolve('')));
  beforeEach(() => {
    vi.useFakeTimers(); allowed = true;
    api = { getNights: vi.fn(() => of(overview())), getNightRuns: vi.fn(() => of(runs([{ run: run('1'), cut: false }]))), getNightRun: vi.fn(() => of(run('1', { lines: [{ utc: '2026-12-24T04:30:00Z', level: 'Information', text: 'hello' }] }))), askNightRun: vi.fn(() => of(undefined)) };
    TestBed.configureTestingModule({ imports: [AdminNightsComponent], providers: [provideRouter([]), { provide: AdminService, useValue: api },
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
    expect(text(f)).toContain('Tracks missing on 2 days: 23 aircraft, the most on 21 Dec (21). “Read flights again” rebuilds most of them.');
    expect(text(f)).toContain('13 rebuilt');
    const cells = [...(f.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('.tracks .cell')];
    expect(cells.map(c => c.textContent)).toEqual(['✓', '21', '✓', '2', '✓']);
    cells[1].click(); f.detectChanges();
    expect(f.componentInstance.chosen()).toMatchObject({ from: '2026-12-21', station: null, days: 1 });
    expect(text(f)).toContain('21 aircraft without a track');
  });

  it('shows the gaps and catches up over the period', () => {
    const f = make();
    expect(f.nativeElement.querySelectorAll('td .cell--none')).toHaveLength(1);
    expect(f.nativeElement.textContent).toContain('1 station-day missing');
    button(f, 'Catch up').click();
    expect(api.askNightRun).toHaveBeenCalledWith({ from: '2026-12-20', to: '2026-12-24', onlyMissing: true });
  });

  it('recomputes the Lden of the cell that is clicked', () => {
    const f = make();
    (f.nativeElement.querySelector('[data-cell="0-1"]') as HTMLElement).click(); f.detectChanges();
    button(f, 'Recompute Lden').click();
    expect(api.askNightRun).toHaveBeenCalledWith({ from: '2026-12-21', to: '2026-12-21', pointId: 'A' });
  });

  it('asks twice before it reads the flights again, and never for more than three days', () => {
    const f = make(), c = f.componentInstance;
    c.pick(0, null); f.detectChanges();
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
    const f = make(), card = f.nativeElement.querySelector('.metar') as HTMLElement;
    expect(card.textContent).toContain('2 half hour(s) without a report and 1 with one that lacks a figure, over 1 day(s)');
    expect(card.querySelector('[aria-pressed="true"]')!.getAttribute('aria-label')).toBe('2026-12-22: 45 whole reports of 48');
    expect(card.querySelector('.metar__gaps')!.textContent).toContain('No report 00:00–01:00');
    expect(f.nativeElement.querySelector('.tiles').textContent).toContain('237 of 240 half hours');
    button(f, 'Choose the days').click();
    expect(f.componentInstance.choice()).toEqual({ station: null, from: 1, to: 2 });
  });

  it('replays a run that was cut', () => {
    const request: RunRequest = { id: 'r', askedUtc: '', askedBy: 'admin', from: '2026-12-21', to: '2026-12-22', flights: false, pointId: 'A', onlyMissing: false };
    api.getNightRuns.mockReturnValue(of(runs([{ run: run('3', { request, endUtc: null, state: 'Running' }), cut: true }])));
    const f = make();
    button(f, 'Replay').click();
    expect(api.askNightRun).toHaveBeenCalledWith({ from: '2026-12-21', to: '2026-12-22', flights: false, pointId: 'A', onlyMissing: false });
  });

  it('only shows to those who may not launch, and says when the agent cannot be reached', () => {
    allowed = false;
    api.getNightRuns.mockReturnValue(throwError(() => ({ error: { detail: 'not yet' } })));
    const f = make();
    expect(button(f, 'Catch up')).toBeUndefined();
    expect(f.nativeElement.textContent).toContain('not yet');
    expect(f.nativeElement.querySelectorAll('td .cell[data-cell]')).toHaveLength(10);
  });
});

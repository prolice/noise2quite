import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { RouteCheckDayState, RouteCheckDays } from '../../../core/models/route-check.models';
import { ApiService } from '../../../core/services/api.service';
import { RouteCheckDaysComponent, routeCheckBadge } from './route-check-days.component';

const day = (date: string, over: Partial<RouteCheckDayState> = {}): RouteCheckDayState => ({
  date, saved: true, stored: true, current: true, computedAtUtc: 1798300000, by: 'daily check', millis: 600,
  flights: 100, followed: 90, deviated: 4, notAssessable: 5, noRoute: 1, overflights: 20, local: 2, light: 7, ...over,
});
const none = { stored: false, current: false, computedAtUtc: null, by: null, millis: null, flights: null, followed: null, deviated: null, notAssessable: null, noRoute: null, overflights: null, local: null, light: null };
const state = (days: RouteCheckDayState[], over: Partial<RouteCheckDays> = {}): RouteCheckDays => ({
  airport: 'TEST', timezone: 'Europe/Brussels', routesLoaded: true, departureRoutes: 3, approachRoutes: 2, fingerprint: 'abc123', everyMinutes: 15, keepDays: 400,
  lastPassUtc: '2026-12-26T05:45:00Z', lastError: null, lastNote: null, lastStored: 1, running: null, days, ...over,
});

describe('daily route check in the night runs', () => {
  it('says on its tab what there is to look at', () => {
    expect(routeCheckBadge(null).say).toBe('…');
    expect(routeCheckBadge(state([], { routesLoaded: false }))).toEqual({ state: 'none', say: 'no route loaded' });
    expect(routeCheckBadge(state([day('2026-12-25')]))).toEqual({ state: 'ok', say: 'up to date' });
    expect(routeCheckBadge(state([day('2026-12-25', none), day('2026-12-24', { ...none, saved: false })]))).toEqual({ state: 'bad', say: '1 day to judge' });
    expect(routeCheckBadge(state([day('2026-12-25')], { running: '2026-12-25' })).state).toBe('run');
    expect(routeCheckBadge(state([day('2026-12-25')], { lastError: 'no database' })).state).toBe('bad');
  });

  function show(data: RouteCheckDays) {
    const api = { computeRouteCheckDays: vi.fn(() => of({ done: ['2026-12-23'], skipped: [] })) };
    TestBed.configureTestingModule({ imports: [RouteCheckDaysComponent], providers: [provideRouter([]), { provide: ApiService, useValue: api }] });
    const fixture = TestBed.createComponent(RouteCheckDaysComponent);
    fixture.componentInstance.state = data;
    fixture.detectChanges();
    return { fixture, api, page: fixture.nativeElement as HTMLElement, c: fixture.componentInstance };
  }

  it('shows each day, the oldest first, with the totals of those that are judged', () => {
    const { page, c } = show(state([day('2026-12-25', none), day('2026-12-24', { current: false }), day('2026-12-23', { deviated: 6, followed: 88 })]));
    expect([...page.querySelectorAll('.col .state')].map(e => e.textContent!.trim())).toEqual(['✓', '↻', '!']);
    expect(c.total()).toEqual({ flights: 200, deviated: 10, share: 10 / 188 * 100 });
    expect(c.day()!.date).toBe('2026-12-24');                       // the last judged day is open
    expect(page.querySelector('.lead')!.textContent).toContain('1 day(s) saved and not judged yet');
    expect(page.querySelector('.detail')!.textContent).toContain('Judged with other routes');
    expect(page.querySelector('.col .sr')!.textContent).toContain('88 followed, 6 deviations');
  });

  it('asks for the days from the first to the last, then has the state read again', () => {
    const { page, api, c, fixture } = show(state([day('2026-12-25', none), day('2026-12-24', none), day('2026-12-23')]));
    let again = 0;
    c.again.subscribe(() => again++);
    const button = [...page.querySelectorAll('button')].find(b => b.textContent!.includes('missing'))!;
    expect(button.textContent).toContain('Judge the 2 missing day(s)');
    button.click();
    fixture.detectChanges();
    expect(api.computeRouteCheckDays).toHaveBeenCalledWith('2026-12-24', '2026-12-25');
    expect(again).toBe(1);
    expect(page.querySelector('.note')!.textContent).toContain('1 day(s) judged and kept');
  });
});

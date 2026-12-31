import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpRequest, HttpResponse } from '@angular/common/http';
import { of } from 'rxjs';

/** The choice is read once, when the code is loaded. */
async function pageAt(hash: string) {
  vi.resetModules();
  location.hash = hash;
  return import('./airport-choice');
}
const sent = (page: Awaited<ReturnType<typeof pageAt>>, url: string, params = {}) => {
  let out!: HttpRequest<unknown>;
  page.airportInterceptor(new HttpRequest('GET', url, { params: undefined }).clone({ setParams: params }), r => { out = r; return of(new HttpResponse()); });
  return out.params.get('airport');
};

describe('The airport of the page', () => {
  afterEach(() => { sessionStorage.clear(); localStorage.clear(); location.hash = ''; });

  it('is Charleroi for an address that names none, and the requests do not say it', async () => {
    const page = await pageAt('#/map?mode=tracks');
    expect(page.airportCode()).toBe('EBCI');
    expect(sent(page, '/api/points')).toBeNull();
  });

  it('is that of the address, before the last choice', async () => {
    localStorage.setItem('n2q.airport', 'EBBR');
    expect((await pageAt('#/map')).airportCode()).toBe('EBBR');
    const page = await pageAt('#/map?airport=eblg&mode=replay');
    expect(page.airportCode()).toBe('EBLG');
    expect(page.airportQuery()).toEqual({ airport: 'EBLG' });
    expect((await pageAt('#/admin')).airportCode()).toBe('EBLG');
  });

  it('goes with every request, except those of the account and those that say another one', async () => {
    const page = await pageAt('#/map?airport=EBLG');
    expect(sent(page, 'https://api.example/api/history/days')).toBe('EBLG');
    expect(sent(page, 'https://api.example/api/history/days', { airport: 'EBCI' })).toBe('EBCI');
    expect(sent(page, 'https://api.example/api/auth/refresh')).toBeNull();
    expect(sent(page, 'aero/ebci.json')).toBeNull();
  });

  it('is never something that is not a code', async () => {
    const { airportIn } = await pageAt('');
    for (const bad of ['#/map', '#/map?airport=', '#/map?airport=EBL', '#/map?airport=../x', '#/map?airport=EBLGG']) expect(airportIn(bad), bad).toBeNull();
  });
});

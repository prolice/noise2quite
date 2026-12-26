import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AuthService } from '../auth/auth.service';
import { RouteAccessService } from './route-access.service';

describe('RouteAccessService', () => {
  function start(permissions: string[]) {
    const held = signal(permissions);
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), { provide: AuthService, useValue: { hasPermission: (code: string) => held().includes(code) } }],
    });
    const access = TestBed.inject(RouteAccessService), http = TestBed.inject(HttpTestingController);
    TestBed.tick();
    return { access, http, held };
  }
  const state = (over: object) => ({ airport: 'EBCI', permitted: true, exempt: false, open: true, granted: false, sourcePage: null, documents: [], ...over });

  it('asks nothing for an account that may not open the check', () => {
    const { access, http } = start([]);
    http.expectNone(r => r.url.endsWith('/api/user/route-proof'));
    expect([access.permitted(), access.granted(), access.offered()]).toEqual([false, false, false]);
  });

  it('offers the check to an account that has not handed in the charts, and opens it once it has', () => {
    const { access, http } = start(['Feature.CheckAirportRoutes']);
    http.expectOne(r => r.url.endsWith('/api/user/route-proof')).flush(state({}));
    expect([access.granted(), access.offered()]).toEqual([false, true]);

    access.refresh();
    expect(access.offered()).toBe(false);   // not known until the server answers
    http.expectOne(r => r.url.endsWith('/api/user/route-proof')).flush(state({ granted: true }));
    expect([access.granted(), access.offered()]).toEqual([true, false]);
  });

  it('offers nothing while no chart is asked for, and closes when the server refuses', () => {
    const { access, http } = start(['Feature.CheckAirportRoutes']);
    http.expectOne(r => r.url.endsWith('/api/user/route-proof')).flush(state({ open: false }));
    expect([access.granted(), access.offered()]).toEqual([false, false]);
    access.refresh();
    http.expectOne(r => r.url.endsWith('/api/user/route-proof')).flush('', { status: 500, statusText: 'Error' });
    expect(access.granted()).toBe(false);
  });
});

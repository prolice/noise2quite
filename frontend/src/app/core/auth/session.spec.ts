/** Guards, return to the requested page, and what ends a session: the real routes and services. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { AuthService } from './auth.service';
import { authGuard } from './auth.guard';
import { permissionGuard } from './permission.guard';
import { authInterceptor } from './auth.interceptor';

@Component({ template: '' }) class Page {}

function token(permissions: string[], expiresInS = 900, extra = {}) {
  const payload = { sub: '1', exp: Math.floor(Date.now() / 1000) + expiresInS, permission: permissions, permissions, ...extra };
  return `h.${btoa(JSON.stringify(payload))}.s`;
}
const tokens = (...permissions: string[]) => ({
  accessToken: token(permissions), refreshToken: 'R2', expiresAt: new Date(Date.now() + 900_000).toISOString(),
});

describe('Session and guards', () => {
  let http:   HttpTestingController;
  let router: Router;

  function start() {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting(),
        provideRouter([
          { path: 'account', canMatch: [authGuard], component: Page },
          { path: 'admin', canMatch: [permissionGuard], data: { permission: 'Feature.ViewAdminPanel' },
            children: [{ path: 'users/:id', component: Page }] },
          { path: 'login', component: Page }, { path: 'map', component: Page }, { path: 'unauthorized', component: Page },
        ]),
      ],
    });
    http   = TestBed.inject(HttpTestingController);
    router = TestBed.inject(Router);
  }
  const signedInWith = (access: string) => {
    localStorage.setItem('n2q_access_token', access);
    localStorage.setItem('n2q_refresh_token', 'R1');
  };

  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
  afterEach(() => { http.verify(); TestBed.inject(AuthService).ngOnDestroy(); localStorage.clear(); });

  it('sends a visitor to the login page, then back to the page they asked for', async () => {
    start();
    await router.navigateByUrl('/admin/users/7?tab=vnp');
    expect(router.url).toBe('/login?returnUrl=%2Fadmin%2Fusers%2F7%3Ftab%3Dvnp');

    const login = TestBed.inject(AuthService).login('me', 'secret');
    http.expectOne(r => r.url.endsWith('/login')).flush(tokens('Feature.ViewAdminPanel'));
    await login;
    await vi.waitFor(() => expect(router.url).toBe('/admin/users/7?tab=vnp'));
  });

  it('opens the map after a login that nobody asked for, and never another site', async () => {
    start();
    for (const start of ['/login', '/login?returnUrl=https:%2F%2Fevil.example']) {
      await router.navigateByUrl(start);
      const login = TestBed.inject(AuthService).login('me', 'secret');
      http.expectOne(() => true).flush(tokens());
      await login;
      await vi.waitFor(() => expect(router.url).toBe('/map'));
    }
  });

  it('refuses a page whose permission is missing', async () => {
    signedInWith(token(['Feature.ViewVnp']));
    start();
    await router.navigateByUrl('/admin/users/7');
    expect(router.url).toBe('/unauthorized');
  });

  it('renews an expired token before it decides', async () => {
    signedInWith(token([], -10));
    start();
    const opened = router.navigateByUrl('/account');
    await vi.waitFor(() => http.expectOne(r => r.url.endsWith('/refresh')).flush(tokens()));
    await opened;
    expect(router.url).toBe('/account');
  });

  it('asks one renewal for several demands at once', async () => {
    signedInWith(token([]));
    start();
    const auth = TestBed.inject(AuthService);
    const both = Promise.all([auth.refreshAccessToken(), auth.refreshAccessToken()]);
    http.expectOne(r => r.url.endsWith('/refresh')).flush(tokens());
    expect(await both).toEqual([true, true]);
  });

  it.each([[503, true], [429, true], [0, true], [401, false]])(
    'a renewal answered with %i keeps the session: %s', async (status, kept) => {
      signedInWith(token([]));
      start();
      const auth  = TestBed.inject(AuthService);
      const asked = auth.refreshAccessToken();
      http.expectOne(() => true).flush(null, { status, statusText: 'x' });
      expect(await asked).toBe(false);
      expect(auth.getAccessToken() !== null).toBe(kept);
      expect(auth.isLoggedIn()).toBe(kept);
    });
});

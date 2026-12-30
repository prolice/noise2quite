/** Guards, return to the requested page, and what ends a session: the real routes and services. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { environment } from '../../../environments/environment';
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

  it('asks for a code when the account has a second step, then opens the page asked for', async () => {
    start();
    await router.navigateByUrl('/admin/users/7');
    const auth  = TestBed.inject(AuthService);
    const login = auth.login('me', 'secret');
    http.expectOne(r => r.url.endsWith('/login')).flush({ twoFactorTicket: 'T' });
    await login;
    expect([auth.codeAsked(), auth.isLoggedIn()]).toEqual([true, false]);
    expect(router.url).toContain('/login');

    const code = auth.sendCode('123456');
    const sent = http.expectOne(r => r.url.endsWith('/api/auth/two-factor'));
    expect(sent.request.body).toEqual({ ticket: 'T', code: '123456' });
    sent.flush(tokens('Feature.ViewAdminPanel'));
    await code;
    await vi.waitFor(() => expect(router.url).toBe('/admin/users/7'));
    expect(auth.codeAsked()).toBe(false);
  });

  it('sends an administrator without a second step to their account', async () => {
    signedInWith(token([], 900, { must_enable_two_factor: 'true' }));
    start();
    await router.navigateByUrl('/admin/users/7');
    expect(router.url).toBe('/account');
  });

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

  it.each([['/map', '/map'], ['/account', '/login?returnUrl=%2Faccount']])('a session over on %s leads to %s, and says so', async (page, then) => {
    signedInWith(token([]));
    start();
    await router.navigateByUrl(page);
    const auth  = TestBed.inject(AuthService);
    const asked = auth.refreshAccessToken();
    http.expectOne(() => true).flush(null, { status: 401, statusText: 'x' });
    await asked;
    await vi.waitFor(() => expect(router.url).toBe(then));
    expect(auth.sessionOver()).toBe(true);
  });

  it('asks the server at the end of the last token, without anybody doing anything', async () => {
    vi.useFakeTimers();
    try {
      signedInWith(token([], 40));
      localStorage.setItem('n2q_token_expiry', new Date(Date.now() + 40_000).toISOString());
      start();
      const auth = TestBed.inject(AuthService);
      await vi.advanceTimersByTimeAsync(39_000);
      http.expectNone(() => true);
      await vi.advanceTimersByTimeAsync(1_500);
      http.expectOne(r => r.url.endsWith('/refresh')).flush(null, { status: 401, statusText: 'x' });
      await vi.advanceTimersByTimeAsync(0);
      expect([auth.isLoggedIn(), auth.sessionOver()]).toEqual([false, true]);
    } finally { vi.useRealTimers(); }
  });

  /** What another tab does: it writes the storage, then this one hears of it. */
  const otherTab = (access: string | null, refresh: string | null) => {
    if (access) localStorage.setItem('n2q_access_token', access); else localStorage.removeItem('n2q_access_token');
    if (refresh) localStorage.setItem('n2q_refresh_token', refresh); else localStorage.removeItem('n2q_refresh_token');
    window.dispatchEvent(new StorageEvent('storage', { key: 'n2q_refresh_token', newValue: refresh }));
  };

  it('takes the session another tab renewed while waiting for its turn', async () => {
    signedInWith(token([]));
    start();
    const auth = TestBed.inject(AuthService);
    let turn!: () => void;
    const request = vi.fn(async (_: string, work: () => Promise<boolean>) => { await new Promise<void>(r => turn = r); return work(); });
    vi.stubGlobal('navigator', { ...navigator, locks: { request } });
    try {
      const asked = auth.refreshAccessToken();
      const newer = token(['Feature.ViewVnp']);
      localStorage.setItem('n2q_access_token', newer);
      localStorage.setItem('n2q_refresh_token', 'R9');
      turn();
      expect(await asked).toBe(true);
      expect(auth.getAccessToken()).toBe(newer);
      expect(auth.hasPermission('Feature.ViewVnp')).toBe(true);
    } finally { vi.unstubAllGlobals(); }
  });

  it('follows the other tabs: signed in, then signed out', async () => {
    start();
    const auth = TestBed.inject(AuthService);
    otherTab(token(['Feature.ViewVnp']), 'R1');
    expect(auth.hasPermission('Feature.ViewVnp')).toBe(true);
    otherTab(null, null);
    expect(auth.isLoggedIn()).toBe(false);
    await vi.waitFor(() => expect(router.url).toBe('/login'));
  });

  it('stays signed out when the renewal answers after the logout, and gives the new session back', async () => {
    signedInWith(token([]));
    start();
    const auth  = TestBed.inject(AuthService);
    const asked = auth.refreshAccessToken();
    const renewal = http.expectOne(r => r.url.endsWith('/refresh'));
    const left = auth.logout();
    http.expectOne(r => r.url.endsWith('/revoke')).flush(null);
    await left;
    renewal.flush(tokens());
    expect(await asked).toBe(false);
    expect(auth.isLoggedIn()).toBe(false);
    const back = http.expectOne(r => r.url.endsWith('/revoke'));
    expect(back.request.body).toEqual({ refreshToken: 'R2' });
    back.flush(null);
  });

  it.each([['1', 'R2'], ['2', 'R9']])('a renewal that crosses the storage of another tab, for account %s, keeps %s', async (sub, kept) => {
    signedInWith(token([]));
    start();
    const asked = TestBed.inject(AuthService).refreshAccessToken();
    otherTab(token([], 900, { sub }), 'R9');
    http.expectOne(r => r.url.endsWith('/refresh')).flush(tokens());
    expect(await asked).toBe(true);
    expect(localStorage.getItem('n2q_refresh_token')).toBe(kept);
    if (kept === 'R9') http.expectOne(r => r.url.endsWith('/revoke')).flush(null);
  });

  it('retries with the token renewed meanwhile, without asking another', () => {
    signedInWith(token([]));
    start();
    let answer: unknown;
    TestBed.inject(HttpClient).get(`${environment.apiBaseUrl}/api/user/profile`).subscribe(a => answer = a);
    const first = http.expectOne(() => true);
    const newer = token(['x']);
    localStorage.setItem('n2q_access_token', newer);
    first.flush(null, { status: 401, statusText: 'x' });
    return vi.waitFor(() => {
      const again = http.expectOne(r => r.url.endsWith('/profile'));
      expect(again.request.headers.get('Authorization')).toBe(`Bearer ${newer}`);
      again.flush('ok');
      expect(answer).toBe('ok');
    });
  });

  it('gives the token to our server only', () => {
    signedInWith(token([]));
    start();
    for (const [url, sent] of [
      [`${environment.apiBaseUrl}/api/user/profile`, true],
      [`${environment.apiBaseUrl}/api/user/profile?next=/api/auth/login`, true],
      [`${environment.apiBaseUrl}/api/auth/login`, false],
      ['https://evil.example/api/user/profile', false],
      [`https://evil.example/?u=${environment.apiBaseUrl}/api/`, false],
    ] as const) {
      TestBed.inject(HttpClient).get(url).subscribe();
      const asked = http.expectOne(() => true);
      expect(asked.request.headers.has('Authorization'), url).toBe(sent);
      asked.flush(null);
    }
  });
});

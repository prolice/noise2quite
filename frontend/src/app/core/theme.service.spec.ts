import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { AuthService } from './auth/auth.service';
import { ProfileThemeService, ThemeService, readTheme } from './theme.service';

describe('light or dark', () => {
  const signedIn = signal(false);
  let http: HttpTestingController, theme: ThemeService;

  beforeEach(() => {
    localStorage.clear();
    signedIn.set(false);
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), { provide: AuthService, useValue: { isLoggedIn: signedIn } }] });
    http  = TestBed.inject(HttpTestingController);
    theme = TestBed.inject(ThemeService);
  });
  const start = () => { TestBed.inject(ProfileThemeService); TestBed.tick(); };

  it('is light until the user chooses, then remembered in the browser', () => {
    start();
    expect(theme.theme()).toBe('light');
    theme.toggle();
    TestBed.tick();
    expect(localStorage.getItem('n2q.theme')).toBe('dark');
    http.verify();                                    // a visitor has no profile
    expect(readTheme(' Dark ')).toBe('dark');
    expect(readTheme('blue')).toBeNull();
  });

  it('takes the choice of the profile, without writing it back', () => {
    signedIn.set(true);
    start();
    http.expectOne({ method: 'GET' }).flush({ theme: 'dark' });
    TestBed.tick();
    expect(theme.theme()).toBe('dark');
    http.verify();
  });

  it('saves a new choice in the profile, and nothing else of it', () => {
    signedIn.set(true);
    start();
    http.expectOne({ method: 'GET' }).flush({ theme: null });
    theme.toggle();
    TestBed.tick();
    expect(http.expectOne({ method: 'PUT' }).request.body).toEqual({ theme: 'dark' });
  });

  it('never overwrites a profile that could not be read', () => {
    signedIn.set(true);
    start();
    http.expectOne({ method: 'GET' }).flush('', { status: 503, statusText: 'x' });
    theme.toggle();
    TestBed.tick();
    http.verify();
  });
});

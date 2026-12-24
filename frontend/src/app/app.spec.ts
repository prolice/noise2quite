import '@angular/compiler';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { App } from './app';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([])],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should render the router outlet (app shell has no h1)', async () => {
    const fixture  = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    // The App component is a pure router shell — its only content is <router-outlet>.
    expect(compiled.querySelector('router-outlet')).toBeTruthy();
  });

  it('should NOT render nav.navbar in the app shell (global navbar removed)', async () => {
    const fixture  = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    // NavbarComponent has been removed from the shell. Only the map topbar is used.
    const navElement = compiled.querySelector('nav.navbar') as HTMLElement | null;
    expect(navElement).toBeFalsy();
  });

  it('app shell template should only contain router-outlet', () => {
    const fixture  = TestBed.createComponent(App);
    const compiled = fixture.nativeElement as HTMLElement;
    // Strip whitespace text nodes and check there are no extra elements
    const children = Array.from(compiled.children).filter(
      el => el.tagName.toLowerCase() !== 'router-outlet'
    );
    expect(children).toHaveLength(0);
  });

  it('hides the splash screen on every page but the map, which does it itself', async () => {
    const hide = vi.fn();
    vi.stubGlobal('n2qHideSplash', hide);
    for (const [path, times] of [['map', 0], ['admin', 1]] as const) {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ imports: [App], providers: [provideRouter([{ path: '**', children: [] }])] });
      TestBed.createComponent(App).detectChanges();
      await TestBed.inject(Router).navigateByUrl('/' + path);
      expect(hide).toHaveBeenCalledTimes(times);
    }
    vi.unstubAllGlobals();
  });
});


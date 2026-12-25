import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { MapWindowsService, windowsOf } from './map-windows';

describe('the floating windows', () => {
  const visit = () => { TestBed.resetTestingModule(); return TestBed.inject(MapWindowsService); };
  beforeEach(() => { localStorage.clear(); window.innerWidth = 1400; });

  it('lists only those that exist in each mode', () => {
    const ids = (...a: Parameters<typeof windowsOf>) => windowsOf(...a).map(w => w.id);
    expect(ids('replay', false)).toEqual(['replay', 'weather', 'coordinates', 'legend', 'notice']);
    expect(ids('tracks', false)).toEqual(['flights', 'weather', 'coordinates']);
    expect(ids('replay', true)).toEqual(['replay', 'cameras', 'scene', 'weather']);
    expect(ids('tracks', true)).toEqual(['flights', 'cameras', 'scene', 'day', 'weather']);
    expect(ids('live', false)).not.toContain('replay');
  });

  it('closes a window, and gives it back', () => {
    const windows = visit();
    windows.close('legend');
    expect(windows.shown('legend')).toBe(false);
    windows.toggle('legend');
    expect(windows.shown('legend')).toBe(true);
  });

  it('remembers what was closed, except what a mode needs', () => {
    const windows = visit();
    windows.close('weather'); windows.close('replay');
    const again = visit();
    expect(again.shown('weather')).toBe(false);
    expect(again.shown('replay')).toBe(true);
  });

  it('starts without the legend on a small screen, until it is asked for', () => {
    window.innerWidth = 390;
    const phone = visit();
    expect(phone.shown('legend')).toBe(false);
    phone.show('legend');
    expect(visit().shown('legend')).toBe(true);
  });

  it('starts normally when what it kept cannot be read', () => {
    localStorage.setItem('n2q.closed-windows', '{oops');
    expect(visit().shown('legend')).toBe(true);
  });
});

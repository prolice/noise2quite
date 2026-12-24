import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { AuthService } from '../../../core/auth/auth.service';
import { MapDataService } from './map-data.service';

describe('MapDataService', () => {
  let service: MapDataService;
  let http:    HttpTestingController;
  let sizes:   number[];
  const person = signal<{ id: string } | null>(null);

  const answer = (...ids: string[]) =>
    ({ type: 'FeatureCollection', features: ids.map(id => ({ properties: { id } })) });
  const down = { status: 503, statusText: 'Service Unavailable' };

  beforeEach(() => {
    vi.useFakeTimers();
    person.set(null);
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(),
      { provide: AuthService, useValue: { currentUser: person } }] });
    service = TestBed.inject(MapDataService);
    http    = TestBed.inject(HttpTestingController);
    sizes   = [];
    service.points$.subscribe(points => sizes.push(points.features.length));
  });
  afterEach(() => { http.verify({ ignoreCancelled: true }); vi.useRealTimers(); });

  it('says nothing while the server starts, and asks again', () => {
    http.expectOne(() => true).flush('', down);
    expect(service.failed()).toBe(false);
    vi.advanceTimersByTime(2_000);
    http.expectOne(() => true).flush(answer('A'));
    expect(sizes).toEqual([1]);
  });

  it('says that it failed, tries again by itself, then forgets the failure', () => {
    http.expectOne(() => true).flush('', { status: 500, statusText: 'Internal Server Error' });
    expect(service.failed()).toBe(true);

    vi.advanceTimersByTime(4_999);
    http.expectNone(() => true);
    vi.advanceTimersByTime(1);
    http.expectOne(() => true).flush(answer('A'));
    expect(service.failed()).toBe(false);
    expect(sizes).toEqual([1]);
  });

  it('reload() does not wait for the next automatic try', () => {
    http.expectOne(() => true).flush('', down);
    service.reload();
    http.expectOne(() => true).flush(answer('A'));
    vi.advanceTimersByTime(60_000);
    http.expectNone(() => true);           // the try that was planned is gone
  });

  it('forgets the private points at once when the person changes, not when their token is renewed', () => {
    http.expectOne(() => true).flush(answer('A'));
    person.set({ id: 'ann' }); TestBed.tick();
    http.expectOne(() => true).flush(answer('A', 'P-1'));
    person.set({ id: 'ann' }); TestBed.tick();
    http.expectNone(() => true);

    person.set(null); TestBed.tick();
    expect(sizes.at(-1)).toBe(0);
    expect(service.getFeatureById('P-1')).toBeUndefined();
    http.expectOne(() => true).flush(answer('A'));
    expect(sizes).toEqual([1, 0, 2, 0, 1]);
  });

  it('a late answer does not replace that of the latest demand', () => {
    const first = http.expectOne(() => true);
    service.reload();
    expect(first.cancelled).toBe(true);
    http.expectOne(() => true).flush(answer('A', 'B'));
    expect(sizes).toEqual([2]);
    expect(service.getFeatureById('B')).toBeDefined();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MapDataService } from './map-data.service';

describe('MapDataService', () => {
  let service: MapDataService;
  let http:    HttpTestingController;
  let sizes:   number[];

  const answer = (...ids: string[]) =>
    ({ type: 'FeatureCollection', features: ids.map(id => ({ properties: { id } })) });
  const down = { status: 503, statusText: 'Service Unavailable' };

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    service = TestBed.inject(MapDataService);
    http    = TestBed.inject(HttpTestingController);
    sizes   = [];
    service.points$.subscribe(points => sizes.push(points.features.length));
  });
  afterEach(() => { http.verify({ ignoreCancelled: true }); vi.useRealTimers(); });

  it('says that it failed, tries again by itself, then forgets the failure', () => {
    http.expectOne(() => true).flush('', down);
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

  it('a late answer does not replace that of the latest demand', () => {
    const first = http.expectOne(() => true);
    service.reload();
    expect(first.cancelled).toBe(true);
    http.expectOne(() => true).flush(answer('A', 'B'));
    expect(sizes).toEqual([2]);
    expect(service.getFeatureById('B')).toBeDefined();
  });
});

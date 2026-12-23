import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MetarService } from './metar.service';

describe('MetarService', () => {
  let service: MetarService;
  let http:    HttpTestingController;
  const minutes = (n: number) => vi.advanceTimersByTime(n * 60_000);
  const report  = () => ({ icaoId: 'EBCI', observedAtUtc: new Date().toISOString() });
  const down    = { status: 503, statusText: 'Service Unavailable' };

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    service = TestBed.inject(MetarService);
    http    = TestBed.inject(HttpTestingController);
    service.start();
  });
  afterEach(() => { service.stop(); http.verify({ ignoreCancelled: true }); vi.useRealTimers(); });

  it('comes back after a minute while there is nothing to show, then every 5 minutes', () => {
    http.expectOne(() => true).flush(null, { status: 204, statusText: 'No Content' });
    minutes(1);
    http.expectOne(() => true).flush(report());
    expect(service.current()?.icaoId).toBe('EBCI');
    minutes(4);
    http.expectNone(() => true);
    minutes(1);
    http.expectOne(() => true).flush(report());
  });

  it('keeps the report through a failure, but not beyond 90 minutes', () => {
    http.expectOne(() => true).flush(report());
    minutes(5);
    for (let age = 5; age <= 90; age++) {
      http.expectOne(() => true).flush('', down);
      expect(service.current()).not.toBeNull();
      minutes(1);
    }
    http.expectOne(() => true).flush('', down);
    expect(service.current()).toBeNull();
  });

  it('asks nothing more once stopped', () => {
    http.expectOne(() => true).flush(report());
    service.stop();
    minutes(60);
    http.expectNone(() => true);
  });
});

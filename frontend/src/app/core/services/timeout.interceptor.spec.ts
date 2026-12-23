import { describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { API_TIMEOUT_MS, timeoutInterceptor } from './timeout.interceptor';

describe('timeoutInterceptor', () => {
  function timeoutOf(url: string, body: unknown = null) {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptors([timeoutInterceptor])), provideHttpClientTesting()],
    });
    TestBed.inject(HttpClient).post(url, body).subscribe();
    return TestBed.inject(HttpTestingController).expectOne(() => true).request.timeout;
  }

  it('limits every request to the API', () => expect(timeoutOf('http://x/api/live')).toBe(API_TIMEOUT_MS));
  it('lets a file take its time', () => expect(timeoutOf('http://x/api/overlays', new FormData())).toBeUndefined());
  it('leaves other sites alone', () => expect(timeoutOf('https://tiles.example/1')).toBeUndefined());
});

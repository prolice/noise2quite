import { HttpErrorResponse } from '@angular/common/http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Observable, defer, of, throwError } from 'rxjs';
import { MAX_WAIT_MS, isStarting, waitForServer } from './server-wait';

const failure = (status: number, error?: unknown) => new HttpErrorResponse({ status, error });

describe('waiting for the server', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('tells a server that starts from one that answers', () => {
    expect([0, 502, 503, 504].map(s => isStarting(failure(s)))).toEqual([true, true, true, true]);
    expect([400, 401, 403, 429, 500].map(s => isStarting(failure(s)))).toEqual([false, false, false, false, false]);
    expect(isStarting(failure(503, { title: 'Service Unavailable', detail: 'Not configured.' }))).toBe(false);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(isStarting(failure(0))).toBe(false);
  });

  const run = (answer: () => Observable<string>) => {
    const seen = { value: '', error: 0, waits: 0, asked: 0 };
    defer(() => { seen.asked++; return answer(); }).pipe(waitForServer(() => seen.waits++))
      .subscribe({ next: v => { seen.value = v; }, error: e => { seen.error = e.status; } });
    return seen;
  };

  it('asks again until the answer comes', async () => {
    let left = 3;
    const seen = run(() => left-- > 0 ? throwError(() => failure(0)) : of('flights'));
    expect(seen).toMatchObject({ value: '', waits: 1 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seen).toEqual({ value: 'flights', error: 0, waits: 3, asked: 4 });
  });

  it('passes a refusal on at once', () => {
    expect(run(() => throwError(() => failure(401)))).toEqual({ value: '', error: 401, waits: 0, asked: 1 });
  });

  it('gives up in the end', async () => {
    const seen = run(() => throwError(() => failure(503)));
    await vi.advanceTimersByTimeAsync(MAX_WAIT_MS - 5000);
    expect(seen.error).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seen.error).toBe(503);
  });
});

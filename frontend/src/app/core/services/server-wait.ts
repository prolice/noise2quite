import { HttpErrorResponse } from '@angular/common/http';
import { MonoTypeOperatorFunction, retry, throwError, timer } from 'rxjs';

/** A new version takes about a minute to start, and so does a server that was asleep. */
export const MAX_WAIT_MS = 120_000;

/**
 * Nobody answers yet: the server starts. A refusal or a failure of the application is an answer.
 * Status 0 is also what the browser gives for an answer of the host, which names no allowed site.
 */
export function isStarting(error: unknown): boolean {
  if (!(error instanceof HttpErrorResponse)) return false;
  if (error.status === 0) return navigator.onLine !== false;
  const ours = typeof error.error === 'object' && !!error.error?.title;
  return [502, 503, 504].includes(error.status) && !ours;
}

/** Asks again while the server starts, two minutes at most. Only for what can be asked twice. */
export function waitForServer<T>(onWait: () => void): MonoTypeOperatorFunction<T> {
  let since: number | null = null;
  return retry({
    delay: (error, failures) => {
      since ??= Date.now();
      if (!isStarting(error) || Date.now() - since >= MAX_WAIT_MS) return throwError(() => error);
      onWait();
      return timer(Math.min(1000 + 1000 * failures, 5000));
    },
  });
}

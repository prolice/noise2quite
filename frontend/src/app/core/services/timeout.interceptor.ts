import { HttpInterceptorFn } from '@angular/common/http';

/** The slowest answer waits up to 15 s for the weather service. */
export const API_TIMEOUT_MS = 30_000;

/** No request to the API waits for ever, except the sending of a file. */
export const timeoutInterceptor: HttpInterceptorFn = (req, next) =>
  next(req.url.includes('/api/') && req.timeout === undefined && !(req.body instanceof FormData)
    ? req.clone({ timeout: API_TIMEOUT_MS })
    : req);

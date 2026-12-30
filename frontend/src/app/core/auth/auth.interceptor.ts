import { HttpInterceptorFn, HttpErrorResponse } from '@angular/common/http';
import { inject } from '@angular/core';
import { from, switchMap, catchError, throwError } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AuthService } from './auth.service';

const API_ORIGIN = new URL(environment.apiBaseUrl, location.href).origin;

/** Paths that should NOT receive a Bearer token. */
const PUBLIC_URLS = [
  '/api/auth/login',
  '/api/auth/two-factor',
  '/api/auth/register',
  '/api/auth/refresh',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
  '/api/auth/exchange-code',
];

/**
 * Functional HTTP interceptor that:
 * 1. Attaches `Authorization: Bearer <token>` to API requests.
 * 2. On 401 response, attempts token refresh and retries the request once.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  // The token goes to our server only: another address may well contain "/api/".
  // Public paths first, without AuthService: it renews an expired token while it is being created.
  const { origin, pathname } = new URL(req.url, location.href);
  if (origin !== API_ORIGIN || !pathname.startsWith('/api/') || PUBLIC_URLS.includes(pathname)) {
    return next(req);
  }

  const auth  = inject(AuthService);
  const token = auth.getAccessToken();
  const authedReq = token
    ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } })
    : req;

  return next(authedReq).pipe(
    catchError((error: HttpErrorResponse) => {
      if (error.status === 401 && token) {
        // Renewed since this request left: its new token is enough. Otherwise ask for one.
        const current = auth.getAccessToken();
        return from(current && current !== token ? Promise.resolve(true) : auth.refreshAccessToken()).pipe(
          switchMap(success => {
            if (success) {
              const newToken = auth.getAccessToken();
              const retryReq = req.clone({
                setHeaders: { Authorization: `Bearer ${newToken}` },
              });
              return next(retryReq);
            }
            if (!auth.getAccessToken()) auth.logout();   // refused, not merely unanswered
            return throwError(() => error);
          }),
        );
      }
      return throwError(() => error);
    }),
  );
};


import { HttpInterceptorFn, HttpErrorResponse } from '@angular/common/http';
import { inject } from '@angular/core';
import { from, switchMap, catchError, throwError } from 'rxjs';
import { AuthService } from './auth.service';

/** URLs that should NOT receive a Bearer token. */
const PUBLIC_URLS = [
  '/api/auth/login',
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
  // First, without AuthService: it renews an expired token while it is being created.
  if (PUBLIC_URLS.some(url => req.url.includes(url))) {
    return next(req);
  }

  // Only attach token to API calls
  if (!req.url.includes('/api/')) {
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
        // Try refresh
        return from(auth.refreshAccessToken()).pipe(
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


import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { MsalGuard } from '@azure/msal-angular';

/**
 * AuthGuard
 *
 * Wraps MsalGuard so all auth decisions go through a single entry point.
 * Apply to any route that requires authentication:
 *
 *   { path: 'account', canActivate: [authGuard], ... }
 *
 * Unauthenticated users are redirected to Entra External ID automatically
 * by MsalGuard; on failure they land on /map (configured in msalGuardConfig).
 */
export const authGuard: CanActivateFn = (route, state) => {
  const msalGuard = inject(MsalGuard);
  const router    = inject(Router);

  // Delegate to MsalGuard – it handles the redirect flow
  return msalGuard.canActivate(route, state);
};


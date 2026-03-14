import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

/**
 * Permission guard – checks that the user has the required permission.
 *
 * Usage in route config:
 * ```ts
 * {
 *   path: 'admin',
 *   canActivate: [permissionGuard],
 *   data: { permission: 'Feature.ViewAdminPanel' },
 *   ...
 * }
 * ```
 */
export const permissionGuard: CanActivateFn = (route) => {
  const auth   = inject(AuthService);
  const router = inject(Router);

  if (!auth.isLoggedIn()) {
    return router.createUrlTree(['/login']);
  }

  const requiredPermission = route.data?.['permission'] as string | undefined;
  if (!requiredPermission) {
    return true;  // No specific permission required
  }

  if (auth.hasPermission(requiredPermission)) {
    return true;
  }

  return router.createUrlTree(['/unauthorized']);
};


import { inject } from '@angular/core';
import { CanMatchFn, Router } from '@angular/router';
import { AuthService } from './auth.service';
import { loginPage } from './auth.guard';

/**
 * Permission guard – checks that the user has the required permission.
 *
 * Usage in route config:
 * ```ts
 * {
 *   path: 'admin',
 *   canMatch: [permissionGuard],
 *   data: { permission: 'Feature.ViewAdminPanel' },
 *   ...
 * }
 * ```
 */
export const permissionGuard: CanMatchFn = async (route) => {
  const auth   = inject(AuthService);
  const router = inject(Router);
  const login  = loginPage(router);

  await auth.ready;
  if (!auth.isLoggedIn()) return login;

  const required = route.data?.['permission'] as string | undefined;
  if (!required || auth.hasPermission(required)) return true;
  // They have the permission, once their second step is on: that is done in their account.
  return router.createUrlTree([auth.currentUser()?.mustEnableTwoFactor ? '/account' : '/unauthorized']);
};

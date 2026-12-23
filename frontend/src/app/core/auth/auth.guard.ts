import { inject } from '@angular/core';
import { CanMatchFn, Router, UrlTree } from '@angular/router';
import { AuthService } from './auth.service';

/** Sends visitors to the login page, which brings them back to the page they asked for. */
export const authGuard: CanMatchFn = async () => {
  const auth  = inject(AuthService);
  const login = loginPage(inject(Router));
  await auth.ready;
  return auth.isLoggedIn() || login;
};

export function loginPage(router: Router): UrlTree {
  const returnUrl = router.currentNavigation()?.extractedUrl.toString();
  return router.createUrlTree(['/login'], { queryParams: returnUrl ? { returnUrl } : {} });
}

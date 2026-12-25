import { Routes } from '@angular/router';
import { authGuard } from './core/auth/auth.guard';
import { permissionGuard } from './core/auth/permission.guard';

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    redirectTo: 'map',
  },
  {
    // Public: lazy-load the map feature (no authentication required)
    path: 'map',
    loadChildren: () =>
      import('./features/map/map.routes').then((m) => m.MAP_ROUTES),
  },
  // Public: documentation. Its texts are read before, in the language of the visitor.
  { path: 'docs', pathMatch: 'full', redirectTo: 'docs/top' },
  {
    path: 'docs/:chapter',
    resolve: { docs: () => import('./features/docs/docs-text').then((m) => m.loadDocs()) },
    loadComponent: () => import('./features/docs/docs.component').then((m) => m.DocsComponent),
  },
  {
    // Public: login page
    path: 'login',
    loadComponent: () =>
      import('./features/auth/login/login.component').then((m) => m.LoginComponent),
  },
  {
    // Public: registration page
    path: 'register',
    loadComponent: () =>
      import('./features/auth/register/register.component').then((m) => m.RegisterComponent),
  },
  {
    // Public: forgot password page
    path: 'forgot-password',
    loadComponent: () =>
      import('./features/auth/forgot-password/forgot-password.component').then((m) => m.ForgotPasswordComponent),
  },
  {
    // Public: reset password page (with token)
    path: 'reset-password',
    loadComponent: () =>
      import('./features/auth/reset-password/reset-password.component').then((m) => m.ResetPasswordComponent),
  },
  {
    // Public: OAuth callback handler
    path: 'auth/callback',
    loadComponent: () =>
      import('./features/auth/callback/auth-callback.component').then((m) => m.AuthCallbackComponent),
  },
  {
    // Public: access denied page
    path: 'unauthorized',
    loadComponent: () =>
      import('./features/unauthorized/unauthorized.component').then((m) => m.UnauthorizedComponent),
  },
  {
    // Protected: requires authentication
    path: 'account',
    canMatch: [authGuard],
    loadComponent: () =>
      import('./features/account/account.component').then((m) => m.AccountComponent),
  },
  {
    // Protected: requires ViewAdminPanel permission
    path: 'admin',
    canMatch: [permissionGuard],
    data: { permission: 'Feature.ViewAdminPanel' },
    loadChildren: () =>
      import('./features/admin/admin.routes').then((m) => m.ADMIN_ROUTES),
  },
  {
    path: '**',
    redirectTo: 'map',
  },
];

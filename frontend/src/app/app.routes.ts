import { Routes } from '@angular/router';
import { authGuard } from './core/auth/auth.guard';
import { airportReady } from './core/airport/airport-ready';
import { permissionGuard } from './core/auth/permission.guard';

export const routes: Routes = [
  {
    // Public: what the site is, and the airport to look at. Its texts are read before, in the language of the visitor.
    path: '',
    pathMatch: 'full',
    resolve: { guide: () => import('./features/guide/guide-text').then((m) => m.loadGuide()) },
    loadComponent: () => import('./features/welcome/welcome.component').then((m) => m.WelcomeComponent),
  },
  // Public: the guide for everyone, one page for each subject.
  { path: 'guide', pathMatch: 'full', redirectTo: 'guide/journey' },
  {
    path: 'guide/:page',
    resolve: { guide: () => import('./features/guide/guide-text').then((m) => m.loadGuide()) },
    loadComponent: () => import('./features/guide/guide.component').then((m) => m.GuideComponent),
  },
  {
    // Public: lazy-load the map feature (no authentication required)
    path: 'map',
    resolve: { airport: airportReady },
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
    // Public: what the site keeps about people. Its text is read before, in the language of the visitor.
    path: 'privacy',
    resolve: { privacy: () => import('./features/privacy/privacy-text').then((m) => m.loadPrivacy()) },
    loadComponent: () => import('./features/privacy/privacy.component').then((m) => m.PrivacyComponent),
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
    // Protected, from Premium: which aircraft flew over an address, and how many do.
    path: 'which-aircraft',
    canMatch: [permissionGuard],
    data: { permission: 'Feature.IdentifyAircraft' },
    resolve: { airport: airportReady },
    loadComponent: () =>
      import('./features/which-aircraft/which-aircraft-page.component').then((m) => m.WhichAircraftPageComponent),
  },
  {
    // Protected, from Premium: how busy each station should be.
    path: 'forecast',
    canMatch: [permissionGuard],
    data: { permission: 'Feature.ViewNoiseForecast' },
    resolve: { airport: airportReady },
    loadComponent: () =>
      import('./features/forecast/forecast-page.component').then((m) => m.ForecastPageComponent),
  },
  {
    // Protected: requires ViewAdminPanel permission
    path: 'admin',
    canMatch: [permissionGuard],
    data: { permission: 'Feature.ViewAdminPanel' },
    resolve: { airport: airportReady },
    // Its texts first: some are looked up as soon as its code is loaded.
    loadChildren: async () => {
      await (await import('./features/admin/i18n/load-admin-texts')).loadAdminTexts();
      return (await import('./features/admin/admin.routes')).ADMIN_ROUTES;
    },
  },
  {
    path: '**',
    redirectTo: 'map',
  },
];

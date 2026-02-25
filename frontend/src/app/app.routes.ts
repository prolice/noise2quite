import { Routes } from '@angular/router';
import { authGuard } from './core/auth/auth.guard';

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
  {
    // Protected: requires Entra External ID login
    path: 'account',
    canActivate: [authGuard],
    loadComponent: () =>
      import('./features/account/account.component').then((m) => m.AccountComponent),
  },
  {
    path: '**',
    redirectTo: 'map',
  },
];

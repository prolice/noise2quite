import { inject } from '@angular/core';
import { Router, Routes } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { permissionGuard } from '../../core/auth/permission.guard';

export const ADMIN_ROUTES: Routes = [
  {
    // The accounts and their addresses: only for whoever manages them. The others start with the night runs.
    path: '',
    pathMatch: 'full',
    canMatch: [() => inject(AuthService).hasPermission('Feature.ManageUsers') || inject(Router).createUrlTree(['/admin/nights'])],
    loadComponent: () =>
      import('./user-list/user-list.component').then(m => m.AdminUserListComponent),
  },
  {
    path: 'users/:id',
    canMatch: [permissionGuard],
    data: { permission: 'Feature.ManageUsers' },
    loadComponent: () =>
      import('./user-detail/user-detail.component').then(m => m.AdminUserDetailComponent),
  },
  {
    // Requires Feature.ManageRoles in addition to the parent Feature.ViewAdminPanel.
    // Users who can view the admin panel but cannot manage roles are redirected to /unauthorized.
    path: 'access-levels',
    canMatch: [permissionGuard],
    data: { permission: 'Feature.ManageRoles' },
    loadComponent: () =>
      import('./access-levels/access-levels.component').then(m => m.AdminAccessLevelsComponent),
  },
  {
    // Seen by every administrator; asking for a run needs Feature.ManagePublicVnp, checked by the API.
    path: 'nights',
    loadComponent: () => import('./nights/nights.component').then(m => m.AdminNightsComponent),
  },
  {
    // Seen and tried by every administrator; saving needs Feature.ManagePublicVnp, checked by the API.
    path: 'stations',
    loadComponent: () => import('./stations/stations.component').then(m => m.AdminStationsComponent),
  },
  {
    // Seen by every administrator; the key of the collectors needs Feature.ManagePublicVnp, checked by the API.
    path: 'measures',
    loadComponent: () => import('./measures/measures.component').then(m => m.AdminMeasuresComponent),
  },
  {
    // Seen by every administrator: the measured and the computed level of a station on one time axis.
    path: 'analysis',
    loadComponent: () => import('./analysis/analysis.component').then(m => m.AdminAnalysisComponent),
  },
  {
    // The official charts an account hands in to see how the flights followed the published routes.
    path: 'charts',
    loadComponent: () => import('./charts/charts.component').then(m => m.AdminChartsComponent),
  },
  {
    // How the flights of a day followed the published routes. The API lets in the accounts that receive the routes.
    path: 'route-check',
    loadComponent: () => import('./route-check/route-check.component').then(m => m.AdminRouteCheckComponent),
  },
  {
    // Seen and tried by every administrator; saving needs Feature.ManagePublicVnp, checked by the API.
    path: 'forecast',
    loadComponent: () => import('./forecast/admin-forecast.component').then(m => m.AdminForecastComponent),
  },
  {
    // The assistant that adds an airport. Changes need Feature.SwitchAirport, checked by the API.
    path: 'airports',
    loadComponent: () => import('./airports/admin-airports.component').then(m => m.AdminAirportsComponent),
  },
  {
    path: 'which-aircraft',
    loadComponent: () => import('./which-aircraft/admin-which-aircraft.component').then(m => m.AdminWhichAircraftComponent),
  },
];

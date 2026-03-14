import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/auth/permission.guard';

export const ADMIN_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./user-list/user-list.component').then(m => m.AdminUserListComponent),
  },
  {
    path: 'users/:id',
    loadComponent: () =>
      import('./user-detail/user-detail.component').then(m => m.AdminUserDetailComponent),
  },
  {
    // Requires Feature.ManageRoles in addition to the parent Feature.ViewAdminPanel.
    // Users who can view the admin panel but cannot manage roles are redirected to /unauthorized.
    path: 'access-levels',
    canActivate: [permissionGuard],
    data: { permission: 'Feature.ManageRoles' },
    loadComponent: () =>
      import('./access-levels/access-levels.component').then(m => m.AdminAccessLevelsComponent),
  },
];

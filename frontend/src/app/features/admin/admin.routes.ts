import { Routes } from '@angular/router';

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
    path: 'access-levels',
    loadComponent: () =>
      import('./access-levels/access-levels.component').then(m => m.AdminAccessLevelsComponent),
  },
];

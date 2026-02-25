import { Routes } from '@angular/router';

export const MAP_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./components/map/map.component').then((m) => m.MapComponent),
  },
];


import { describe, it, expect } from 'vitest';
import { routes } from './app.routes';
import { Route } from '@angular/router';

/**
 * Route accessibility tests — verify that all existing routes
 * remain present and correctly configured after the navigation refactor.
 */
describe('Application Routes', () => {
  const flatPaths = extractPaths(routes);

  it('opens on the welcome page, without a login', () => {
    const first = routes.find(r => r.path === '');
    expect(first?.loadComponent).toBeTruthy();
    expect(first?.redirectTo).toBeUndefined();
    expect(first?.canActivate).toBeUndefined();
  });

  it('has the guide, open to everyone, and sends /guide to its first page', () => {
    expect(routes.find(r => r.path === 'guide')?.redirectTo).toBe('guide/journey');
    const page = routes.find(r => r.path === 'guide/:page');
    expect(page?.loadComponent).toBeTruthy();
    expect(page?.canActivate).toBeUndefined();
  });

  it('should have /map route', () => {
    expect(flatPaths).toContain('map');
  });

  it('should have /login route', () => {
    expect(flatPaths).toContain('login');
  });

  it('should have /register route', () => {
    expect(flatPaths).toContain('register');
  });

  it('should have /forgot-password route', () => {
    expect(flatPaths).toContain('forgot-password');
  });

  it('should have /reset-password route', () => {
    expect(flatPaths).toContain('reset-password');
  });

  it('should have /auth/callback route', () => {
    expect(flatPaths).toContain('auth/callback');
  });

  it('should have /unauthorized route', () => {
    expect(flatPaths).toContain('unauthorized');
  });

  it('should have /account route (protected)', () => {
    const accountRoute = routes.find(r => r.path === 'account');
    expect(accountRoute).toBeTruthy();
    expect(accountRoute?.canMatch).toBeDefined();
    expect(accountRoute!.canMatch!.length).toBeGreaterThan(0);
  });

  it('should have /admin route (protected with permission)', () => {
    const adminRoute = routes.find(r => r.path === 'admin');
    expect(adminRoute).toBeTruthy();
    expect(adminRoute?.canMatch).toBeDefined();
    expect(adminRoute?.data?.['permission']).toBe('Feature.ViewAdminPanel');
  });

  it('should have a wildcard redirect to /map', () => {
    const wildcard = routes.find(r => r.path === '**');
    expect(wildcard).toBeTruthy();
    expect(wildcard?.redirectTo).toBe('map');
  });

  it('should not have duplicate route paths', () => {
    const paths = routes
      .filter(r => r.path !== undefined && r.path !== '**')
      .map(r => r.path);
    const unique = [...new Set(paths)];
    expect(paths.length).toBe(unique.length);
  });

  it('should lazy-load map feature module', () => {
    const mapRoute = routes.find(r => r.path === 'map');
    expect(mapRoute?.loadChildren).toBeDefined();
  });

  it('should lazy-load admin feature module', () => {
    const adminRoute = routes.find(r => r.path === 'admin');
    expect(adminRoute?.loadChildren).toBeDefined();
  });
});

/** Recursively extract all route paths */
function extractPaths(routeList: Route[], prefix = ''): string[] {
  const result: string[] = [];
  for (const r of routeList) {
    if (r.path !== undefined && r.path !== '**') {
      const full = prefix ? `${prefix}/${r.path}` : r.path;
      if (full) result.push(full);
      if (r.children) {
        result.push(...extractPaths(r.children, full));
      }
    }
  }
  return result;
}


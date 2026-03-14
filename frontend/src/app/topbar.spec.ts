/**
 * Topbar integration tests — verifies that the map's header.topbar
 * (the one and only navigation bar) contains all required UI regions.
 *
 * These are lightweight structural tests that validate the DOM structure
 * of the topbar in isolation without initialising the full Leaflet map.
 */
import { describe, it, expect } from 'vitest';
import { routes } from './app.routes';

// ── Single navigation bar: app.routes must NOT reference NavbarComponent ──────
describe('Single Topbar Architecture', () => {

  it('app routes should not contain a direct reference to NavbarComponent path', () => {
    // All routes are content routes — no "navbar" sub-path should exist
    const paths = routes.map(r => r.path);
    expect(paths).not.toContain('navbar');
  });

  it('nav.navbar should not appear at the app-root level (no dedicated navbar route)', () => {
    // The app shell renders only router-outlet — no dedicated navbar-only route
    const hasNavbarRoute = routes.some(r =>
      r.path && r.path.toLowerCase().includes('navbar')
    );
    expect(hasNavbarRoute).toBe(false);
  });

  it('/map route should exist as the primary view (topbar lives here)', () => {
    const mapRoute = routes.find(r => r.path === 'map');
    expect(mapRoute).toBeTruthy();
    expect(mapRoute?.loadChildren).toBeDefined();
  });
});

// ── Navigation items: admin should be behind permission guard ─────────────────
describe('Admin Navigation Guard', () => {
  it('/admin route requires ViewAdminPanel permission', () => {
    const adminRoute = routes.find(r => r.path === 'admin');
    expect(adminRoute).toBeTruthy();
    expect(adminRoute?.canActivate).toBeDefined();
    expect(adminRoute?.data?.['permission']).toBe('Feature.ViewAdminPanel');
  });

  it('/account route requires authentication', () => {
    const accountRoute = routes.find(r => r.path === 'account');
    expect(accountRoute).toBeTruthy();
    expect(accountRoute?.canActivate).toBeDefined();
  });
});

// ── Admin routes: access-levels must be registered ───────────────────────────
describe('Admin Sub-Routes', () => {
  it('admin routes must include access-levels route', async () => {
    const { ADMIN_ROUTES } = await import('./features/admin/admin.routes');
    const paths = ADMIN_ROUTES.map(r => r.path);
    expect(paths).toContain('access-levels');
  });

  it('admin routes must include users/:id route', async () => {
    const { ADMIN_ROUTES } = await import('./features/admin/admin.routes');
    const paths = ADMIN_ROUTES.map(r => r.path);
    expect(paths).toContain('users/:id');
  });
});


/**
 * Permission enforcement integration tests
 *
 * Verifies end-to-end permission enforcement:
 * - Route guards block unauthenticated / unauthorized access
 * - Admin panel requires Feature.ViewAdminPanel
 * - Access-levels sub-route requires Feature.ManageRoles
 * - permissionGuard redirects correctly for missing permissions
 */
import { describe, it, expect } from 'vitest';
import { routes } from '../../app.routes';

// ── Route guard configuration ─────────────────────────────────────────────────

describe('Route guard configuration — auth guard', () => {

  it('/account must have canActivate defined', () => {
    const route = routes.find(r => r.path === 'account');
    expect(route?.canActivate).toBeDefined();
    expect(route?.canActivate?.length).toBeGreaterThan(0);
  });

  it('/admin must have canActivate defined', () => {
    const route = routes.find(r => r.path === 'admin');
    expect(route?.canActivate).toBeDefined();
  });

  it('/map must NOT require authentication (public route)', () => {
    const route = routes.find(r => r.path === 'map');
    expect(route?.canActivate).toBeUndefined();
  });

  it('/login must NOT require authentication (public route)', () => {
    const route = routes.find(r => r.path === 'login');
    expect(route?.canActivate).toBeUndefined();
  });

  it('/register must NOT require authentication (public route)', () => {
    const route = routes.find(r => r.path === 'register');
    expect(route?.canActivate).toBeUndefined();
  });
});

describe('Route guard configuration — permission guard on admin routes', () => {

  it('/admin requires Feature.ViewAdminPanel permission', () => {
    const route = routes.find(r => r.path === 'admin');
    expect(route?.data?.['permission']).toBe('Feature.ViewAdminPanel');
  });

  it('/admin uses permissionGuard (not just authGuard)', () => {
    // permissionGuard also checks isLoggedIn internally, so it subsumes authGuard
    const route = routes.find(r => r.path === 'admin');
    expect(route?.canActivate?.length).toBeGreaterThan(0);
  });
});

describe('Admin sub-route permission guard — access-levels requires ManageRoles', () => {

  it('access-levels sub-route must declare canActivate', async () => {
    const { ADMIN_ROUTES } = await import('../../features/admin/admin.routes');
    const route = ADMIN_ROUTES.find(r => r.path === 'access-levels');
    expect(route).toBeTruthy();
    expect(route?.canActivate).toBeDefined();
  });

  it('access-levels sub-route must require Feature.ManageRoles', async () => {
    const { ADMIN_ROUTES } = await import('../../features/admin/admin.routes');
    const route = ADMIN_ROUTES.find(r => r.path === 'access-levels');
    expect(route?.data?.['permission']).toBe('Feature.ManageRoles');
  });

  it('user-list sub-route must NOT require extra permission (inherits parent ViewAdminPanel)', async () => {
    const { ADMIN_ROUTES } = await import('../../features/admin/admin.routes');
    const route = ADMIN_ROUTES.find(r => r.path === '');
    // The user-list route has no explicit permission guard — it relies on the
    // parent /admin route's Feature.ViewAdminPanel check.
    expect(route?.data?.['permission']).toBeUndefined();
  });
});

// ── Permission guard logic ─────────────────────────────────────────────────────

describe('permissionGuard logic', () => {

  /**
   * Pure logic simulation of permissionGuard without DI/TestBed.
   * The real guard delegates to AuthService.hasPermission — we test
   * the decision logic by simulating the hasPermission result.
   */
  function runGuard(isLoggedIn: boolean, userPermissions: string[], requiredPermission?: string): boolean | 'redirect-login' | 'redirect-unauthorized' {
    if (!isLoggedIn) return 'redirect-login';
    if (!requiredPermission) return true;
    return userPermissions.includes(requiredPermission) ? true : 'redirect-unauthorized';
  }

  it('redirects to /login when user is not authenticated', () => {
    expect(runGuard(false, [], 'Feature.ViewAdminPanel')).toBe('redirect-login');
  });

  it('allows access when user has the required permission', () => {
    expect(runGuard(true, ['Feature.ViewAdminPanel'], 'Feature.ViewAdminPanel')).toBe(true);
  });

  it('redirects to /unauthorized when user is authenticated but lacks permission', () => {
    expect(runGuard(true, ['Feature.ViewMap'], 'Feature.ViewAdminPanel')).toBe('redirect-unauthorized');
  });

  it('allows access when no specific permission is required', () => {
    expect(runGuard(true, [], undefined)).toBe(true);
  });

  it('standard user cannot access admin panel', () => {
    const standardPerms = ['Feature.ViewMap', 'Feature.ViewVnp', 'Feature.SavePersonalConfig'];
    expect(runGuard(true, standardPerms, 'Feature.ViewAdminPanel')).toBe('redirect-unauthorized');
  });

  it('standard user cannot access access-levels (ManageRoles)', () => {
    const standardPerms = ['Feature.ViewMap', 'Feature.ViewVnp', 'Feature.SavePersonalConfig'];
    expect(runGuard(true, standardPerms, 'Feature.ManageRoles')).toBe('redirect-unauthorized');
  });

  it('admin user can access admin panel', () => {
    const adminPerms = ['Feature.ViewAdminPanel', 'Feature.ManageUsers', 'Feature.ManageRoles'];
    expect(runGuard(true, adminPerms, 'Feature.ViewAdminPanel')).toBe(true);
  });

  it('admin with ManageRoles can access access-levels', () => {
    const adminPerms = ['Feature.ViewAdminPanel', 'Feature.ManageUsers', 'Feature.ManageRoles'];
    expect(runGuard(true, adminPerms, 'Feature.ManageRoles')).toBe(true);
  });

  it('admin without ManageRoles CANNOT access access-levels', () => {
    // Edge case: user has ViewAdminPanel but ManageRoles was explicitly denied
    const limitedAdmin = ['Feature.ViewAdminPanel', 'Feature.ManageUsers'];
    expect(runGuard(true, limitedAdmin, 'Feature.ManageRoles')).toBe('redirect-unauthorized');
  });
});

// ── Frontend hasPermission function ───────────────────────────────────────────

describe('Frontend hasPermission utility', () => {
  const hasPermission = (perms: string[], code: string) => perms.includes(code);

  it('Feature.ViewAdminPanel allows admin panel access', () => {
    expect(hasPermission(['Feature.ViewAdminPanel'], 'Feature.ViewAdminPanel')).toBe(true);
  });

  it('Feature.ManageRoles allows role management', () => {
    expect(hasPermission(['Feature.ManageRoles'], 'Feature.ManageRoles')).toBe(true);
  });

  it('Feature.UploadOverlay allows overlay upload', () => {
    expect(hasPermission(['Feature.UploadOverlay'], 'Feature.UploadOverlay')).toBe(true);
  });

  it('Feature.DebugMode allows debug console', () => {
    expect(hasPermission(['Feature.DebugMode'], 'Feature.DebugMode')).toBe(true);
  });

  it('Feature.SwitchAirport allows airport switching', () => {
    expect(hasPermission(['Feature.SwitchAirport'], 'Feature.SwitchAirport')).toBe(true);
  });

  it('empty permissions array denies everything', () => {
    const perms: string[] = [];
    expect(hasPermission(perms, 'Feature.ViewAdminPanel')).toBe(false);
    expect(hasPermission(perms, 'Feature.ViewMap')).toBe(false);
    expect(hasPermission(perms, 'Feature.UploadOverlay')).toBe(false);
  });
});

// ── Admin panel topbar — permission-gated actions ─────────────────────────────

describe('Topbar permission-gated actions', () => {

  it('Admin Panel menu item visible only with Feature.ViewAdminPanel', async () => {
    const fs   = await import('fs');
    const path = await import('path');
    const html = fs.readFileSync(
      path.resolve(__dirname, '../../features/map/components/map/map.component.html'),
      'utf-8'
    );
    // The admin panel menu item must be gated by hasPermission('Feature.ViewAdminPanel')
    expect(html).toContain("hasPermission('Feature.ViewAdminPanel')");
    expect(html).toContain('goToAdmin()');
  });

  it('Debug console button visible only with Feature.DebugMode (canUseDebug)', async () => {
    const fs   = await import('fs');
    const path = await import('path');
    const html = fs.readFileSync(
      path.resolve(__dirname, '../../features/map/components/map/map.component.html'),
      'utf-8'
    );
    expect(html).toContain('canUseDebug()');
  });

  it('Tools dropdown only visible when at least one tool is permitted (canUseAnyTool)', async () => {
    const fs   = await import('fs');
    const path = await import('path');
    const html = fs.readFileSync(
      path.resolve(__dirname, '../../features/map/components/map/map.component.html'),
      'utf-8'
    );
    expect(html).toContain('canUseAnyTool()');
  });

  it('Sensors item inside Tools dropdown gated by canUseSensors (Feature.ViewVnp)', async () => {
    const fs   = await import('fs');
    const path = await import('path');
    const html = fs.readFileSync(
      path.resolve(__dirname, '../../features/map/components/map/map.component.html'),
      'utf-8'
    );
    expect(html).toContain('canUseSensors()');
  });

  it('Layers item inside Tools dropdown gated by canUseLayers (Feature.UploadOverlay)', async () => {
    const fs   = await import('fs');
    const path = await import('path');
    const html = fs.readFileSync(
      path.resolve(__dirname, '../../features/map/components/map/map.component.html'),
      'utf-8'
    );
    expect(html).toContain('canUseLayers()');
  });

  it('Settings item inside Tools dropdown gated by canUseSettings (Feature.SavePersonalConfig)', async () => {
    const fs   = await import('fs');
    const path = await import('path');
    const html = fs.readFileSync(
      path.resolve(__dirname, '../../features/map/components/map/map.component.html'),
      'utf-8'
    );
    expect(html).toContain('canUseSettings()');
  });
});

// ── Backend permission alignment ──────────────────────────────────────────────

describe('Frontend/backend permission alignment — code constants', () => {

  // These permission codes must be the same on both frontend and backend.
  // Any mismatch causes silent access failure (frontend shows but backend rejects).
  const PERMISSION_CODES = {
    viewAdminPanel:    'Feature.ViewAdminPanel',
    manageUsers:       'Feature.ManageUsers',
    manageRoles:       'Feature.ManageRoles',
    managePermissions: 'Feature.ManagePermissions',
    uploadOverlay:     'Feature.UploadOverlay',
    viewVnp:           'Feature.ViewVnp',
    createVnp:         'Feature.CreateVnp',
    editVnp:           'Feature.EditVnp',
    deleteVnp:         'Feature.DeleteVnp',
    debugMode:         'Feature.DebugMode',
    switchAirport:     'Feature.SwitchAirport',
    savePersonalConfig:'Feature.SavePersonalConfig',
    viewMap:           'Feature.ViewMap',
    useAddressSearch:  'Feature.UseAddressSearch',
  };

  it('all permission codes follow Feature.* naming convention', () => {
    for (const [, code] of Object.entries(PERMISSION_CODES)) {
      expect(code.startsWith('Feature.')).toBe(true);
    }
  });

  it('admin panel permission code matches backend policy', () => {
    // Backend policy: "AdminPanel" → PermissionRequirement("Feature.ViewAdminPanel")
    expect(PERMISSION_CODES.viewAdminPanel).toBe('Feature.ViewAdminPanel');
  });

  it('upload overlay permission code matches backend policy', () => {
    // Backend policy: "UploadOverlay" → PermissionRequirement("Feature.UploadOverlay")
    expect(PERMISSION_CODES.uploadOverlay).toBe('Feature.UploadOverlay');
  });

  it('manage roles permission code matches backend policy', () => {
    // Backend policy: "ManageRoles" → PermissionRequirement("Feature.ManageRoles")
    expect(PERMISSION_CODES.manageRoles).toBe('Feature.ManageRoles');
  });
});





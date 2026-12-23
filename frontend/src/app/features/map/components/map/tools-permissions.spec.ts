/**
 * Tools submenu permission logic tests
 *
 * Verifies that Sensors, Layers, and Settings appear under the Tools dropdown
 * only when the connected user holds the corresponding permission codes, and
 * are hidden otherwise.
 *
 * Tests are deliberately lightweight (pure logic, no Angular TestBed) to keep
 * them fast and dependency-free.  The actual signal wiring in MapComponent is
 * covered by topbar.spec.ts (HTML/TS source assertions) and by the navbar
 * component spec (full DOM rendering via TestBed).
 *
 * Permission → submenu mapping:
 *   Feature.ViewVnp             → Sensors  (openVnpConfig)
 *   Feature.UploadOverlay       → Layers   (openOverlayPanel)
 *   Feature.SavePersonalConfig  → Settings (openSettings)
 */
import { describe, it, expect } from 'vitest';

// ─────────────────────────────────────────────────────────────────────────────
// Minimal test harness — mirrors the MapComponent computed signals
// without requiring DI / Angular bootstrap.
// ─────────────────────────────────────────────────────────────────────────────

function buildPermissionGuards(permissions: string[]) {
  const hasPermission = (code: string) => permissions.includes(code);
  return {
    canUseSensors:  () => hasPermission('Feature.ViewVnp'),
    canUseLayers:   () => hasPermission('Feature.UploadOverlay'),
    canUseSettings: () => hasPermission('Feature.SavePersonalConfig'),
    canUseAnyTool:  () =>
      hasPermission('Feature.ViewVnp') ||
      hasPermission('Feature.UploadOverlay') ||
      hasPermission('Feature.SavePersonalConfig'),
  };
}

// Standard user permission set (matches seed data for Member access level)
const STANDARD_USER_PERMS = [
  'Feature.ViewMap',
  'Feature.ViewDashboard',
  'Feature.ViewVnp',
  'Feature.SavePersonalConfig',
  'Feature.UseAddressSearch',
];

// Full admin permission set
const ADMIN_PERMS = [
  ...STANDARD_USER_PERMS,
  'Feature.DebugMode',
  'Feature.SwitchAirport',
  'Feature.ViewAdminPanel',
  'Feature.ManageUsers',
  'Feature.ManageRoles',
  'Feature.ManagePermissions',
  'Feature.CreateVnp',
  'Feature.EditVnp',
  'Feature.DeleteVnp',
  'Feature.ExportData',
  'Feature.UploadOverlay',
  'Feature.ManageSharedConfig',
];

// ── Sensors ───────────────────────────────────────────────────────────────────

describe('Tools › Sensors visibility', () => {

  it('is visible when user has Feature.ViewVnp', () => {
    const g = buildPermissionGuards(['Feature.ViewVnp']);
    expect(g.canUseSensors()).toBe(true);
  });

  it('is visible for a standard user (has Feature.ViewVnp)', () => {
    const g = buildPermissionGuards(STANDARD_USER_PERMS);
    expect(g.canUseSensors()).toBe(true);
  });

  it('is visible for an admin user', () => {
    const g = buildPermissionGuards(ADMIN_PERMS);
    expect(g.canUseSensors()).toBe(true);
  });

  it('is hidden when user lacks Feature.ViewVnp', () => {
    const g = buildPermissionGuards([]);
    expect(g.canUseSensors()).toBe(false);
  });

  it('is hidden for a guest (unauthenticated, no permissions)', () => {
    const g = buildPermissionGuards([]);
    expect(g.canUseSensors()).toBe(false);
  });

  it('is hidden when user has unrelated permissions but not Feature.ViewVnp', () => {
    const g = buildPermissionGuards(['Feature.ViewMap', 'Feature.UseAddressSearch']);
    expect(g.canUseSensors()).toBe(false);
  });
});

// ── Layers ────────────────────────────────────────────────────────────────────

describe('Tools › Layers visibility', () => {

  it('is visible when user has Feature.UploadOverlay', () => {
    const g = buildPermissionGuards(['Feature.UploadOverlay']);
    expect(g.canUseLayers()).toBe(true);
  });

  it('is visible for an admin user', () => {
    const g = buildPermissionGuards(ADMIN_PERMS);
    expect(g.canUseLayers()).toBe(true);
  });

  it('is hidden for a standard user (lacks Feature.UploadOverlay)', () => {
    const g = buildPermissionGuards(STANDARD_USER_PERMS);
    expect(g.canUseLayers()).toBe(false);
  });

  it('is hidden when user has no permissions', () => {
    const g = buildPermissionGuards([]);
    expect(g.canUseLayers()).toBe(false);
  });

  it('is hidden when user has Feature.ViewMap but not Feature.UploadOverlay', () => {
    const g = buildPermissionGuards(['Feature.ViewMap', 'Feature.ViewVnp']);
    expect(g.canUseLayers()).toBe(false);
  });
});

// ── Settings ──────────────────────────────────────────────────────────────────

describe('Tools › Settings visibility', () => {

  it('is visible when user has Feature.SavePersonalConfig', () => {
    const g = buildPermissionGuards(['Feature.SavePersonalConfig']);
    expect(g.canUseSettings()).toBe(true);
  });

  it('is visible for a standard user (has Feature.SavePersonalConfig)', () => {
    const g = buildPermissionGuards(STANDARD_USER_PERMS);
    expect(g.canUseSettings()).toBe(true);
  });

  it('is visible for an admin user', () => {
    const g = buildPermissionGuards(ADMIN_PERMS);
    expect(g.canUseSettings()).toBe(true);
  });

  it('is hidden when user lacks Feature.SavePersonalConfig', () => {
    const g = buildPermissionGuards([]);
    expect(g.canUseSettings()).toBe(false);
  });

  it('is hidden when user has only Feature.ViewMap', () => {
    const g = buildPermissionGuards(['Feature.ViewMap']);
    expect(g.canUseSettings()).toBe(false);
  });
});

// ── Tools group (canUseAnyTool) ───────────────────────────────────────────────

describe('Tools › group visibility (canUseAnyTool)', () => {

  it('Tools group is visible when only Sensors is accessible', () => {
    const g = buildPermissionGuards(['Feature.ViewVnp']);
    expect(g.canUseAnyTool()).toBe(true);
  });

  it('Tools group is visible when only Layers is accessible', () => {
    const g = buildPermissionGuards(['Feature.UploadOverlay']);
    expect(g.canUseAnyTool()).toBe(true);
  });

  it('Tools group is visible when only Settings is accessible', () => {
    const g = buildPermissionGuards(['Feature.SavePersonalConfig']);
    expect(g.canUseAnyTool()).toBe(true);
  });

  it('Tools group is visible when all three tools are accessible', () => {
    const g = buildPermissionGuards(ADMIN_PERMS);
    expect(g.canUseAnyTool()).toBe(true);
  });

  it('Tools group is visible for a standard user (Sensors + Settings)', () => {
    const g = buildPermissionGuards(STANDARD_USER_PERMS);
    expect(g.canUseAnyTool()).toBe(true);
  });

  it('Tools group is hidden when user has no tool permissions', () => {
    const g = buildPermissionGuards([]);
    expect(g.canUseAnyTool()).toBe(false);
  });

  it('Tools group is hidden when user has only ViewMap and UseAddressSearch', () => {
    const g = buildPermissionGuards(['Feature.ViewMap', 'Feature.UseAddressSearch']);
    expect(g.canUseAnyTool()).toBe(false);
  });

  it('Tools group is hidden when user has admin-only perms but no tool perms', () => {
    // Edge case: admin panel access without any tool permissions
    const g = buildPermissionGuards(['Feature.ViewAdminPanel', 'Feature.ManageUsers']);
    expect(g.canUseAnyTool()).toBe(false);
  });
});

// ── End-to-end permission scenarios ──────────────────────────────────────────

describe('Tools › end-to-end permission scenarios', () => {

  it('standard user sees Sensors and Settings but not Layers', () => {
    const g = buildPermissionGuards(STANDARD_USER_PERMS);
    expect(g.canUseSensors()).toBe(true);
    expect(g.canUseLayers()).toBe(false);
    expect(g.canUseSettings()).toBe(true);
    expect(g.canUseAnyTool()).toBe(true);
  });

  it('admin user sees Sensors, Layers, and Settings', () => {
    const g = buildPermissionGuards(ADMIN_PERMS);
    expect(g.canUseSensors()).toBe(true);
    expect(g.canUseLayers()).toBe(true);
    expect(g.canUseSettings()).toBe(true);
    expect(g.canUseAnyTool()).toBe(true);
  });

  it('unauthenticated guest sees none of the tools', () => {
    const g = buildPermissionGuards([]);
    expect(g.canUseSensors()).toBe(false);
    expect(g.canUseLayers()).toBe(false);
    expect(g.canUseSettings()).toBe(false);
    expect(g.canUseAnyTool()).toBe(false);
  });

  it('user with only UploadOverlay sees only Layers (no Sensors, no Settings)', () => {
    const g = buildPermissionGuards(['Feature.UploadOverlay']);
    expect(g.canUseSensors()).toBe(false);
    expect(g.canUseLayers()).toBe(true);
    expect(g.canUseSettings()).toBe(false);
    expect(g.canUseAnyTool()).toBe(true);
  });
});


// ── Actions of the Sensors panel ─────────────────────────────────────────────

describe('Sensors panel › each action has the permission the server asks for', () => {
  it.each([
    ['canCreateVnp', 'Feature.CreateVnp', 'startPlace()'],
    ['canEditVnp',   'Feature.EditVnp',   'vnpEdit(p)'],
    ['canDeleteVnp', 'Feature.DeleteVnp', 'vnpDelete(p.id)'],
  ])('%s', async (signal, permission, action) => {
    const fs   = await import('fs');
    const path = await import('path');
    const read = (file: string) => fs.readFileSync(path.resolve(__dirname, file), 'utf-8');

    expect(read('map.component.ts')).toMatch(
      new RegExp(`${signal}\\s*= computed\\(\\(\\) => this\\.authSvc\\.hasPermission\\('${permission}'\\)\\)`));
    const html = read('map.component.html');
    const at   = html.indexOf(`(click)="${action}"`);
    expect(at).toBeGreaterThan(0);
    expect(html.indexOf(`(click)="${action}"`, at + 1)).toBe(-1);
    expect(html.slice(at - 250, at).split('@if').pop()).toContain(`(${signal}())`);
  });
});

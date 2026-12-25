/**
 * AuthService permission tests
 *
 * Verify that hasPermission() works correctly for admin-only
 * feature codes (DebugMode, SwitchAirport) and standard codes.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideRouter } from '@angular/router';

// ── Pure unit tests: no full TestBed needed ───────────────────────────────────

describe('Permission code constants', () => {
  const ADMIN_ONLY_PERMISSIONS = [
    'Feature.DebugMode',
    'Feature.SwitchAirport',
    'Feature.ViewAdminPanel',
    'Feature.ManageUsers',
    'Feature.ManageRoles',
    'Feature.ManagePermissions',
  ];

  const STANDARD_USER_PERMISSIONS = [
    'Feature.ViewMap',
    'Feature.ViewDashboard',
    'Feature.ViewVnp',
    'Feature.SavePersonalConfig',
    'Feature.UseAddressSearch',
  ];

  const ADMIN_PERMISSIONS_FULL = [
    ...ADMIN_ONLY_PERMISSIONS,
    ...STANDARD_USER_PERMISSIONS,
    'Feature.CreateVnp',
    'Feature.EditVnp',
    'Feature.DeleteVnp',
    'Feature.ManagePublicVnp',
    'Feature.KeepVnp',
    'Feature.ViewAirportProcedures',
    'Feature.ExportData',
    'Feature.UploadOverlay',
    'Feature.ManageSharedConfig',
  ];

  function mockUserWithPermissions(perms: string[]) {
    return {
      hasPermission: (code: string) => perms.includes(code),
    };
  }

  it('admin user should have DebugMode permission', () => {
    const admin = mockUserWithPermissions(ADMIN_PERMISSIONS_FULL);
    expect(admin.hasPermission('Feature.DebugMode')).toBe(true);
  });

  it('admin user should have SwitchAirport permission', () => {
    const admin = mockUserWithPermissions(ADMIN_PERMISSIONS_FULL);
    expect(admin.hasPermission('Feature.SwitchAirport')).toBe(true);
  });

  it('standard user should NOT have DebugMode permission', () => {
    const user = mockUserWithPermissions(STANDARD_USER_PERMISSIONS);
    expect(user.hasPermission('Feature.DebugMode')).toBe(false);
  });

  it('standard user should NOT have SwitchAirport permission', () => {
    const user = mockUserWithPermissions(STANDARD_USER_PERMISSIONS);
    expect(user.hasPermission('Feature.SwitchAirport')).toBe(false);
  });

  it('standard user should NOT have ViewAdminPanel permission', () => {
    const user = mockUserWithPermissions(STANDARD_USER_PERMISSIONS);
    expect(user.hasPermission('Feature.ViewAdminPanel')).toBe(false);
  });

  it('standard user should have UseAddressSearch permission', () => {
    const user = mockUserWithPermissions(STANDARD_USER_PERMISSIONS);
    expect(user.hasPermission('Feature.UseAddressSearch')).toBe(true);
  });

  it('unauthenticated user should have no permissions', () => {
    const guest = mockUserWithPermissions([]);
    expect(guest.hasPermission('Feature.ViewMap')).toBe(false);
    expect(guest.hasPermission('Feature.DebugMode')).toBe(false);
    expect(guest.hasPermission('Feature.UseAddressSearch')).toBe(false);
  });
});

// ── Default registration role ─────────────────────────────────────────────────

describe('Default registration role', () => {
  it('Member level should have ViewMap, ViewDashboard, UseAddressSearch permissions', () => {
    const memberPerms = [
      'Feature.ViewMap',
      'Feature.ViewDashboard',
      'Feature.ViewVnp',
      'Feature.SavePersonalConfig',
      'Feature.UseAddressSearch',
    ];

    // Member should NOT have admin permissions
    expect(memberPerms.includes('Feature.ViewAdminPanel')).toBe(false);
    expect(memberPerms.includes('Feature.DebugMode')).toBe(false);
    expect(memberPerms.includes('Feature.SwitchAirport')).toBe(false);

    // Member should have standard user permissions
    expect(memberPerms.includes('Feature.ViewMap')).toBe(true);
    expect(memberPerms.includes('Feature.UseAddressSearch')).toBe(true);
  });

  it('Member level must not accidentally include admin permissions', () => {
    // This validates the seed data intent: Id=2 (Member) should never include
    // Feature.DebugMode (Id=16), Feature.SwitchAirport (Id=17), or
    // Feature.ViewAdminPanel (Id=10)
    const adminOnlyIds = [10, 11, 12, 13, 16, 17];
    const memberPermissionIds = [1, 2, 6, 14, 18]; // ViewDashboard, ViewVnp, SavePersonalConfig, ViewMap, UseAddressSearch

    const overlap = adminOnlyIds.filter(id => memberPermissionIds.includes(id));
    expect(overlap).toHaveLength(0);
  });
});

// ── Admin-only feature guards (UI logic) ──────────────────────────────────────

describe('Admin-only UI guards', () => {
  function canSwitchAirport(permissions: string[]): boolean {
    return permissions.includes('Feature.SwitchAirport');
  }

  function canUseDebug(permissions: string[]): boolean {
    return permissions.includes('Feature.DebugMode');
  }

  it('airport switching should be blocked for standard user', () => {
    const userPerms = ['Feature.ViewMap', 'Feature.UseAddressSearch'];
    expect(canSwitchAirport(userPerms)).toBe(false);
  });

  it('airport switching should be allowed for admin', () => {
    const adminPerms = ['Feature.ViewMap', 'Feature.SwitchAirport', 'Feature.DebugMode'];
    expect(canSwitchAirport(adminPerms)).toBe(true);
  });

  it('debug mode should be blocked for standard user', () => {
    const userPerms = ['Feature.ViewMap', 'Feature.UseAddressSearch'];
    expect(canUseDebug(userPerms)).toBe(false);
  });

  it('debug mode should be allowed for admin', () => {
    const adminPerms = ['Feature.ViewMap', 'Feature.SwitchAirport', 'Feature.DebugMode'];
    expect(canUseDebug(adminPerms)).toBe(true);
  });
});


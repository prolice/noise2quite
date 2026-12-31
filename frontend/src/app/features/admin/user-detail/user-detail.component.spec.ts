/**
 * Admin user-detail component tests.
 *
 * Covers:
 * - Component renders without crashing
 * - Loading state is shown while user data is pending
 * - User details render once loaded
 * - System account: delete button hidden, Danger Zone shows protected message
 * - Non-system account: delete button visible
 * - Status actions: Activate / Disable / Lock buttons
 * - Password reset token display
 */
import { ɵresolveComponentResources as resolveResources } from '@angular/core';
import { beforeAll, describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed, ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ActivatedRoute } from '@angular/router';
import { Observable, of, throwError } from 'rxjs';
import { AdminUserDetailComponent } from './user-detail.component';
import { AdminService } from '../../../core/services/admin.service';
import {
  AdminUserDetail,
  AccessLevelDto,
  PermissionDto,
} from '../../../core/models/admin.models';
import { AirportService } from '../../../core/services/airport.service';

beforeAll(() => resolveResources(() => Promise.resolve('')));   // the bar has its styles in a file


// ── Test fixtures ─────────────────────────────────────────────────────────────

const SYSTEM_USER: AdminUserDetail = {
  id: 'sys-1',
  username: 'admin',
  email: 'admin@noise2quite.local',
  displayName: 'Administrator',
  firstName: null,
  lastName: null,
  phone: null,
  avatarUrl: null,
  accountStatus: 'Active',
  accessLevel: 'SuperAdmin',
  accessLevelId: 6,
  isSystemAccount: true,
  createdAt: '2024-01-01T00:00:00Z',
  updatedAt: '2024-01-01T00:00:00Z',
  lastLoginAt: null,
  externalProviders: [],
  effectivePermissions: ['Feature.ViewMap', 'Feature.ViewAdminPanel'],
  permissionOverrides: [],
};

const REGULAR_USER: AdminUserDetail = {
  id: 'usr-2',
  username: 'regular',
  email: 'regular@test.com',
  displayName: 'Regular User',
  firstName: 'Regular',
  lastName: 'User',
  phone: null,
  avatarUrl: null,
  accountStatus: 'Active',
  accessLevel: 'Member',
  accessLevelId: 2,
  isSystemAccount: false,
  createdAt: '2024-06-01T00:00:00Z',
  updatedAt: '2024-06-01T00:00:00Z',
  lastLoginAt: '2025-01-15T10:00:00Z',
  externalProviders: [{ provider: 'Google', providerKey: 'g-key-123' }],
  effectivePermissions: ['Feature.ViewMap', 'Feature.ViewVnp'],
  permissionOverrides: [],
};

const MOCK_LEVELS: AccessLevelDto[] = [
  { id: 1, name: 'Guest',      description: null, isDefault: false, sortOrder: 1, permissions: [] },
  { id: 2, name: 'Member',     description: null, isDefault: true,  sortOrder: 2, permissions: [] },
  { id: 6, name: 'SuperAdmin', description: null, isDefault: false, sortOrder: 6, permissions: [] },
];

const MOCK_PERMS: PermissionDto[] = [
  { id: 1, code: 'Feature.ViewMap',       displayName: 'View Map',      category: 'Features', description: null },
  { id: 2, code: 'Feature.ViewAdminPanel', displayName: 'Admin Panel',  category: 'Features', description: null },
];

function createMockAdminService(user: AdminUserDetail = REGULAR_USER) {
  return {
    getUser:                 vi.fn(() => of(user)),
    getAccessLevels:         vi.fn(() => of(MOCK_LEVELS)),
    getPermissions:          vi.fn(() => of(MOCK_PERMS)),
    setAccessLevel:          vi.fn(() => of(undefined)),
    setStatus:               vi.fn(() => of(undefined)),
    setPermissionOverride:   vi.fn(() => of(undefined)),
    removePermissionOverride: vi.fn(() => of(undefined)),
    triggerPasswordReset:    vi.fn((): Observable<void> => of(undefined)),
    deleteUser:              vi.fn(() => of(undefined)),
  };
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async function createComponent(
  user: AdminUserDetail = REGULAR_USER,
  userId = 'usr-2',
): Promise<{ fixture: ComponentFixture<AdminUserDetailComponent>; svc: ReturnType<typeof createMockAdminService> }> {
  const svc = createMockAdminService(user);

  await TestBed.configureTestingModule({
    imports: [AdminUserDetailComponent],
    providers: [
      provideRouter([]),
        { provide: AirportService, useValue: { active: () => ({ icao: 'EBCI', city: 'Charleroi' }) } },
      { provide: AdminService, useValue: svc },
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { params: { id: userId } } },
      },
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(AdminUserDetailComponent);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, svc };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('AdminUserDetailComponent — rendering', () => {

  it('should render the component without crashing', async () => {
    const { fixture } = await createComponent();
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('should call getUser with the route param id on init', async () => {
    const { svc } = await createComponent(REGULAR_USER, 'usr-2');
    expect(svc.getUser).toHaveBeenCalledWith('usr-2');
  });

  it('should display username and email once user is loaded', async () => {
    const { fixture } = await createComponent(REGULAR_USER);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('regular');
    expect(el.textContent).toContain('regular@test.com');
  });

  it('should display the access level in the select', async () => {
    const { fixture } = await createComponent(REGULAR_USER);
    const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
    expect(select).toBeTruthy();
    // Value should match the user's access level id
    expect(fixture.componentInstance.selectedLevelId).toBe(2);
  });

  it('should render topbar with admin navigation links', async () => {
    const { fixture } = await createComponent();
    const topbar = fixture.nativeElement.querySelector('.admin-topbar');
    expect(topbar).toBeTruthy();
    const links = Array.from(topbar.querySelectorAll('a')) as HTMLAnchorElement[];
    expect(links.length).toBeGreaterThan(0);
  });
});

describe('AdminUserDetailComponent — system account protection', () => {

  it('should show "Protected" badge for system accounts', async () => {
    const { fixture } = await createComponent(SYSTEM_USER, 'sys-1');
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Protected');
  });

  it('should NOT show Delete button for system accounts', async () => {
    const { fixture } = await createComponent(SYSTEM_USER, 'sys-1');
    const el = fixture.nativeElement as HTMLElement;
    const deleteBtn = Array.from(el.querySelectorAll('button'))
      .find(b => b.textContent?.includes('Delete User'));
    expect(deleteBtn).toBeFalsy();
  });

  it('should show Delete button for non-system accounts', async () => {
    const { fixture } = await createComponent(REGULAR_USER, 'usr-2');
    const el = fixture.nativeElement as HTMLElement;
    const deleteBtn = Array.from(el.querySelectorAll('button'))
      .find(b => b.textContent?.includes('Delete User'));
    expect(deleteBtn).toBeTruthy();
  });

  it('should disable Disable button for system accounts', async () => {
    const { fixture } = await createComponent(SYSTEM_USER, 'sys-1');
    const el = fixture.nativeElement as HTMLElement;
    const disableBtn = Array.from(el.querySelectorAll('button'))
      .find(b => b.textContent?.trim() === '✕ Disable') as HTMLButtonElement | undefined;
    expect(disableBtn).toBeTruthy();
    expect(disableBtn!.disabled).toBe(true);
  });

  it('should not call deleteUser for system accounts', async () => {
    const { fixture, svc } = await createComponent(SYSTEM_USER, 'sys-1');
    fixture.componentInstance.onDeleteUser();
    expect(svc.deleteUser).not.toHaveBeenCalled();
  });
});

describe('AdminUserDetailComponent — password reset', () => {

  it('should say that the link was sent, and to whom', async () => {
    const { fixture, svc } = await createComponent(REGULAR_USER);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).not.toContain('Link sent');
    fixture.componentInstance.onResetPassword();
    fixture.detectChanges();
    expect(svc.triggerPasswordReset).toHaveBeenCalledWith('usr-2');
    expect(el.textContent).toContain(`Link sent to ${REGULAR_USER.email}`);
  });

  it('should show why nothing was sent', async () => {
    const { fixture, svc } = await createComponent(REGULAR_USER);
    svc.triggerPasswordReset.mockReturnValueOnce(throwError(() => ({ error: { error: 'No mail server.' } })));
    fixture.componentInstance.onResetPassword();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('No mail server.');
    expect(fixture.componentInstance.resetSent()).toBe(false);
  });
});

describe('AdminUserDetailComponent — delete error handling', () => {

  it('should display deleteError when deleteUser API fails', async () => {
    const { fixture, svc } = await createComponent(REGULAR_USER, 'usr-2');
    svc.deleteUser.mockReturnValue(throwError(() => ({ error: { error: 'Cannot delete last admin' } })));
    // Bypass the confirm dialog
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fixture.componentInstance.onDeleteUser();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Cannot delete last admin');
  });
});

describe('AdminUserDetailComponent — effective permissions', () => {

  it('should list all effective permissions as badges', async () => {
    const { fixture } = await createComponent(REGULAR_USER);
    const el = fixture.nativeElement as HTMLElement;
    const badges = el.querySelectorAll('.admin-badge');
    const texts = Array.from(badges).map(b => b.textContent?.trim());
    expect(texts).toContain('Feature.ViewMap');
    expect(texts).toContain('Feature.ViewVnp');
  });
});





describe('AdminUserDetailComponent — refusals', () => {

  it('shows why the server refused a change', async () => {
    const { fixture, svc } = await createComponent(REGULAR_USER);
    svc.setAccessLevel.mockReturnValue(throwError(() => ({ status: 403, error: { error: 'This account or level is above yours.' } })));
    fixture.componentInstance.onChangeLevel();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role=alert]').textContent).toContain('above yours');
  });
});

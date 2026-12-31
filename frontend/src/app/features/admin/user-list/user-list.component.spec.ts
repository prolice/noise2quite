import { ɵresolveComponentResources as resolveResources } from '@angular/core';
import { beforeAll, describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed, ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AdminUserListComponent } from './user-list.component';
import { AuthService } from '../../../core/auth/auth.service';
import { AdminService } from '../../../core/services/admin.service';
import { of } from 'rxjs';
import { PaginatedResult, UserListItem, AccessLevelDto } from '../../../core/models/admin.models';
import { AirportService } from '../../../core/services/airport.service';

beforeAll(() => resolveResources(() => Promise.resolve('')));   // the bar has its styles in a file


function createMockAdminService() {
  return {
    getUsers: vi.fn(() => of<PaginatedResult<UserListItem>>({
      items: [
        {
          id: '1',
          username: 'admin',
          email: 'admin@noise2quite.local',
          displayName: 'Administrator',
          accountStatus: 'Active',
          accessLevel: 'SuperAdmin',
          accessLevelId: 6,
          createdAt: '2024-01-01T00:00:00Z',
          lastLoginAt: null,
          providers: ['Local'],
          isSystemAccount: true,
        },
        {
          id: '2',
          username: 'regular',
          email: 'regular@test.com',
          displayName: 'Regular User',
          accountStatus: 'Active',
          accessLevel: 'Member',
          accessLevelId: 2,
          createdAt: '2024-06-01T00:00:00Z',
          lastLoginAt: null,
          providers: ['Local'],
          isSystemAccount: false,
        },
      ],
      totalCount: 2,
      page: 1,
      pageSize: 25,
    })),
    getAccessLevels: vi.fn(() => of<AccessLevelDto[]>([])),
    setStatus: vi.fn(() => of(undefined)),
    deleteUser: vi.fn(() => of(undefined)),
    getPrivatePointsLimit: vi.fn(() => of({ maxPerUser: 2 })),
    setPrivatePointsLimit: vi.fn(() => of(undefined)),
  };
}

describe('AdminUserListComponent — System Account Protection', () => {
  let fixture: ComponentFixture<AdminUserListComponent>;
  let component: AdminUserListComponent;
  let adminService: ReturnType<typeof createMockAdminService>;

  beforeEach(() => {
    adminService = createMockAdminService();

    TestBed.configureTestingModule({
      imports: [AdminUserListComponent],
      providers: [
        provideRouter([]),
        { provide: AirportService, useValue: { active: () => ({ icao: 'EBCI', city: 'Charleroi' }) } },
        { provide: AdminService, useValue: adminService },
        { provide: AuthService, useValue: { hasPermission: () => true } },
      ],
    });

    fixture = TestBed.createComponent(AdminUserListComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('changes the number of private points per user, and refuses a wrong one', () => {
    expect(component.maxPoints()).toBe(2);
    component.maxPoints.set(5);
    component.saveMaxPoints();
    expect(adminService.setPrivatePointsLimit).toHaveBeenLastCalledWith(5);
    expect(component.maxPointsMsg()).toBe('Saved.');
    for (const wrong of [-1, 51, 1.5, null]) { component.maxPoints.set(wrong); component.saveMaxPoints(); }
    expect(adminService.setPrivatePointsLimit).toHaveBeenCalledTimes(1);
  });

  it('should display system account badge (🔒) for system accounts', () => {
    const el = fixture.nativeElement as HTMLElement;
    const rows = el.querySelectorAll('tbody tr');
    expect(rows.length).toBe(2);

    // System account row
    const systemRow = rows[0];
    const systemBadge = systemRow.querySelector('.admin-badge--system, [title*="System account"]');
    expect(systemBadge).toBeTruthy();
  });

  it('should show Delete button for non-system accounts', () => {
    const el = fixture.nativeElement as HTMLElement;
    const rows = el.querySelectorAll('tbody tr');
    const regularRow = rows[1];
    const deleteBtn = Array.from(regularRow.querySelectorAll('button'))
      .find(b => b.textContent?.includes('Delete'));
    expect(deleteBtn).toBeTruthy();
  });

  it('should NOT show Delete button for system accounts', () => {
    const el = fixture.nativeElement as HTMLElement;
    const rows = el.querySelectorAll('tbody tr');
    const systemRow = rows[0];
    const deleteBtn = Array.from(systemRow.querySelectorAll('button'))
      .find(b => b.textContent?.includes('Delete'));
    expect(deleteBtn).toBeFalsy();
  });

  it('should not call deleteUser for system accounts', () => {
    const systemUser: UserListItem = {
      id: '1',
      username: 'admin',
      email: 'admin@noise2quite.local',
      displayName: 'Administrator',
      accountStatus: 'Active',
      accessLevel: 'SuperAdmin',
      accessLevelId: 6,
      createdAt: '2024-01-01T00:00:00Z',
      lastLoginAt: null,
      providers: ['Local'],
      isSystemAccount: true,
    };
    component.deleteUser(systemUser);
    expect(adminService.deleteUser).not.toHaveBeenCalled();
  });

  it('should disable status toggle for active system accounts', () => {
    const el = fixture.nativeElement as HTMLElement;
    const rows = el.querySelectorAll('tbody tr');
    const systemRow = rows[0];
    const toggleBtn = Array.from(systemRow.querySelectorAll('button'))
      .find(b => b.textContent?.includes('Disable'));
    expect(toggleBtn).toBeTruthy();
    expect((toggleBtn as HTMLButtonElement).disabled).toBe(true);
  });
});


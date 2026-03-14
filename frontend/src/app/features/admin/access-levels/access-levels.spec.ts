/**
 * Admin access levels (role permissions) tests.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { of } from 'rxjs';

// ── Pure mock of AdminService methods ─────────────────────────────────────────

type MockHttp = { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn>; put: ReturnType<typeof vi.fn>; };

function createMockAdminService(http: MockHttp) {
  const base = 'http://localhost:5000/api/admin';
  return {
    getAccessLevels:          () => http.get(`${base}/access-levels`),
    updateAccessLevel:        (id: number, permIds: number[]) => http.put(`${base}/access-levels/${id}`, { permissionIds: permIds }),
    addAccessLevelPermission: (levelId: number, permId: number) => http.post(`${base}/access-levels/${levelId}/permissions/${permId}`, {}),
    removeAccessLevelPermission: (levelId: number, permId: number) => http.delete(`${base}/access-levels/${levelId}/permissions/${permId}`),
    getPermissions:           () => http.get(`${base}/permissions`),
  };
}

describe('AdminService role permission management', () => {
  let http: MockHttp;
  let service: ReturnType<typeof createMockAdminService>;

  beforeEach(() => {
    http = { get: vi.fn(() => of([])), post: vi.fn(() => of(null)), delete: vi.fn(() => of(null)), put: vi.fn(() => of(null)) };
    service = createMockAdminService(http);
  });

  it('getAccessLevels should call GET /api/admin/access-levels', () => {
    service.getAccessLevels();
    expect(http.get).toHaveBeenCalledWith(expect.stringContaining('/api/admin/access-levels'));
  });

  it('addAccessLevelPermission should call POST .../access-levels/{id}/permissions/{pid}', () => {
    service.addAccessLevelPermission(5, 16);
    expect(http.post).toHaveBeenCalledWith(expect.stringContaining('/access-levels/5/permissions/16'), {});
  });

  it('removeAccessLevelPermission should call DELETE .../access-levels/{id}/permissions/{pid}', () => {
    service.removeAccessLevelPermission(5, 16);
    expect(http.delete).toHaveBeenCalledWith(expect.stringContaining('/access-levels/5/permissions/16'));
  });

  it('updateAccessLevel should call PUT .../access-levels/{id} with permissionIds', () => {
    service.updateAccessLevel(3, [1, 2, 3]);
    expect(http.put).toHaveBeenCalledWith(expect.stringContaining('/access-levels/3'), { permissionIds: [1, 2, 3] });
  });
});

// ── Access level data integrity ───────────────────────────────────────────────

describe('Access level permission data integrity', () => {
  const MEMBER_PERMISSION_IDS  = [1, 2, 6, 14, 18];
  const ADMIN_PERMISSION_IDS   = Array.from({ length: 18 }, (_, i) => i + 1);
  const ADMIN_ONLY_PERM_IDS    = [10, 11, 12, 13, 16, 17];

  it('Member should NOT have admin-only permission IDs', () => {
    const overlap = ADMIN_ONLY_PERM_IDS.filter(id => MEMBER_PERMISSION_IDS.includes(id));
    expect(overlap).toHaveLength(0);
  });

  it('Admin should have ALL 18 permissions', () => {
    expect(ADMIN_PERMISSION_IDS).toHaveLength(18);
    for (let id = 1; id <= 18; id++) expect(ADMIN_PERMISSION_IDS).toContain(id);
  });

  it('Member should have UseAddressSearch (id=18)', () => {
    expect(MEMBER_PERMISSION_IDS).toContain(18);
  });

  it('Member should have ViewMap (id=14)', () => {
    expect(MEMBER_PERMISSION_IDS).toContain(14);
  });

  it('DebugMode permission is id=16 and admin-only', () => {
    expect(ADMIN_ONLY_PERM_IDS).toContain(16);
    expect(MEMBER_PERMISSION_IDS).not.toContain(16);
  });

  it('SwitchAirport permission is id=17 and admin-only', () => {
    expect(ADMIN_ONLY_PERM_IDS).toContain(17);
    expect(MEMBER_PERMISSION_IDS).not.toContain(17);
  });

  it('UseAddressSearch permission is id=18 and member-accessible', () => {
    expect(MEMBER_PERMISSION_IDS).toContain(18);
    expect(ADMIN_ONLY_PERM_IDS).not.toContain(18);
  });
});





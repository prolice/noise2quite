import { ExternalProvider } from '../auth/auth.models';

// ── Paginated result ──────────────────────────────────────────────────────────

export interface PaginatedResult<T> {
  items: T[];
  totalCount: number;
  page: number;
  pageSize: number;
}

// ── User list item ────────────────────────────────────────────────────────────

export interface UserListItem {
  id: string;
  username: string;
  email: string;
  displayName: string | null;
  accountStatus: string;
  accessLevel: string;
  accessLevelId: number;
  createdAt: string;
  lastLoginAt: string | null;
  providers: string[];
  isSystemAccount: boolean;
}

// ── User detail (admin view) ──────────────────────────────────────────────────

export interface AdminUserDetail {
  id: string;
  username: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  displayName: string | null;
  phone: string | null;
  avatarUrl: string | null;
  accountStatus: string;
  accessLevel: string;
  accessLevelId: number;
  isSystemAccount: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  externalProviders: ExternalProvider[];
  effectivePermissions: string[];
  permissionOverrides: PermissionOverride[];
  twoFactorEnabled: boolean;
}

// ── Permission override ───────────────────────────────────────────────────────

export interface PermissionOverride {
  permissionId: number;
  permissionCode: string;
  type: 'Grant' | 'Deny';
}

// ── Access level ──────────────────────────────────────────────────────────────

export interface AccessLevelDto {
  id: number;
  name: string;
  description: string | null;
  isDefault: boolean;
  sortOrder: number;
  permissions: PermissionDto[];
}

// ── Permission ────────────────────────────────────────────────────────────────

export interface PermissionDto {
  id: number;
  code: string;
  displayName: string;
  description: string | null;
  category: string;
}

// ── Admin requests ────────────────────────────────────────────────────────────

export interface SetAccessLevelRequest {
  accessLevelId: number;
}

export interface SetAccountStatusRequest {
  status: string;
}

export interface SetPermissionOverrideRequest {
  permissionId: number;
  type: 'Grant' | 'Deny';
}

export interface AdminUserQuery {
  search?: string;
  accessLevelId?: number;
  status?: string;
  provider?: string;
  page?: number;
  pageSize?: number;
}


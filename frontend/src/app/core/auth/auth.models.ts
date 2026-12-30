/** The same as PasswordRules.MinLength on the server. */
export const MIN_PASSWORD_LENGTH = 12;

// ── Auth request/response DTOs ────────────────────────────────────────────────

export interface LoginRequest {
  emailOrUsername: string;
  password: string;
}

export interface RegisterRequest {
  email: string;
  username: string;
  password: string;
  displayName?: string;
}

export interface TokenResponse {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
}

/** Instead of the tokens, for an account with a second step: the code comes next. */
export interface TwoFactorNeeded { twoFactorTicket: string }

export interface TwoFactorState { enabled: boolean; required: boolean; recoveryCodesLeft: number }
export interface TwoFactorSetup { secret: string; uri: string }
export interface TwoFactorEnabled { recoveryCodes: string[]; tokens: TokenResponse }

export interface RefreshRequest {
  refreshToken: string;
}

export interface ExchangeCodeRequest {
  code: string;
  verifier: string;
}

export interface ForgotPasswordRequest {
  email: string;
}

export interface ResetPasswordRequest {
  email: string;
  token: string;
  newPassword: string;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

// ── User models ───────────────────────────────────────────────────────────────

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  displayName: string | null;
  avatarUrl: string | null;
  accessLevel: string;
  permissions: string[];
  /** The password was chosen by someone else: no permission until it is changed. */
  mustChangePassword: boolean;
  /** An administrator without a second step: nothing of the administration until it is on. */
  mustEnableTwoFactor: boolean;
}

export interface UserProfile {
  id: string;
  username: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  displayName: string | null;
  phone: string | null;
  avatarUrl: string | null;
  preferredLanguage: string | null;
  timeZone: string | null;
  theme: string | null;
  accountStatus: string;
  accessLevel: string;
  accessLevelId: number;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  permissions: string[];
  externalProviders: ExternalProvider[];
  /** False for an account that signs in with another service only. */
  hasPassword: boolean;
}

export interface ExternalProvider {
  provider: string;
  providerKey: string;
}

export interface UpdateProfileRequest {
  firstName?: string;
  lastName?: string;
  displayName?: string;
  phone?: string;
  avatarUrl?: string;
  preferredLanguage?: string;
  timeZone?: string;
  theme?: string;
}

// ── Preferences ───────────────────────────────────────────────────────────────

export interface PreferenceDto {
  key: string;
  jsonValue: string;
}

export interface SavePreferencesRequest {
  preferences: PreferenceDto[];
}

// ── Saved VNPs ────────────────────────────────────────────────────────────────

export interface SavedVnpDto {
  id: number;
  vnpId: string;
  name: string | null;
  dataJson: string | null;
  createdAt: string;
}

export interface SaveVnpRequest {
  vnpId: string;
  name?: string;
  dataJson?: string;
}

// ── JWT payload (decoded) ─────────────────────────────────────────────────────

export interface JwtPayload {
  sub: string;
  email: string;
  username: string;
  display_name: string;
  avatar_url: string;
  access_level: string;
  permission: string | string[];
  must_change_password?: string;
  must_enable_two_factor?: string;
  exp: number;
  iat: number;
  jti: string;
}


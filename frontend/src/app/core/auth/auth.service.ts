import { Injectable, inject, signal, computed, OnDestroy } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import {
  AuthUser,
  JwtPayload,
  LoginRequest,
  RegisterRequest,
  TokenResponse,
  ExchangeCodeRequest,
  ForgotPasswordRequest,
  ResetPasswordRequest,
} from './auth.models';

const ACCESS_TOKEN_KEY  = 'n2q_access_token';
const REFRESH_TOKEN_KEY = 'n2q_refresh_token';
const TOKEN_EXPIRY_KEY  = 'n2q_token_expiry';
const RETURN_URL_KEY    = 'n2q_return_url';
/** One tab at a time renews the session. */
const REFRESH_LOCK      = 'n2q_refresh';

/**
 * AuthService – manages JWT-based authentication.
 *
 * Replaces the previous MSAL/Entra integration with a self-issued
 * JWT flow backed by the ASP.NET Core Identity API.
 */
@Injectable({ providedIn: 'root' })
export class AuthService implements OnDestroy {
  private readonly http   = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly base   = environment.apiBaseUrl;

  // ── Reactive state ──────────────────────────────────────────────────────────
  private readonly _user = signal<AuthUser | null>(null);
  readonly currentUser   = this._user.asReadonly();
  readonly isLoggedIn    = computed(() => this._user() !== null);
  readonly permissions   = computed(() => this._user()?.permissions ?? []);

  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshing: Promise<boolean> | null = null;

  /** Resolved once it is known whether the visitor is still signed in. */
  readonly ready: Promise<void>;

  constructor() {
    this.ready = this.restoreSession();
    window.addEventListener('storage', this.onOtherTab);
  }

  // ── Public API ──────────────────────────────────────────────────────────────

  /** Local login with email/username + password. */
  async login(emailOrUsername: string, password: string): Promise<void> {
    const body: LoginRequest = { emailOrUsername, password };
    const tokens = await firstValueFrom(
      this.http.post<TokenResponse>(`${this.base}/api/auth/login`, body)
    );
    this.handleTokens(tokens);
    this.openRequestedPage();
  }

  /** After signing in: the page that asked for it, otherwise the map. */
  openRequestedPage(): void {
    const asked = this.requestedPage() ?? sessionStorage.getItem(RETURN_URL_KEY);
    sessionStorage.removeItem(RETURN_URL_KEY);
    this.router.navigateByUrl(
      this.currentUser()?.mustChangePassword ? '/account' : asked?.startsWith('/') ? asked : '/map');
  }

  private requestedPage(): string | null {
    return this.router.parseUrl(this.router.url).queryParamMap.get('returnUrl');
  }

  /** Register a new local account. */
  async register(email: string, username: string, password: string, displayName?: string): Promise<void> {
    const body: RegisterRequest = { email, username, password, displayName };
    const tokens = await firstValueFrom(
      this.http.post<TokenResponse>(`${this.base}/api/auth/register`, body)
    );
    this.handleTokens(tokens);
    this.openRequestedPage();
  }

  /** Redirect to backend OAuth flow for a social provider. */
  loginWithProvider(provider: 'google' | 'facebook' | 'twitter'): void {
    // The browser leaves the application: the requested page has to survive that.
    const asked = this.requestedPage();
    if (asked) sessionStorage.setItem(RETURN_URL_KEY, asked);
    else sessionStorage.removeItem(RETURN_URL_KEY);
    window.location.href = `${this.base}/api/auth/external/${provider}`;
  }

  /** Exchange a one-time OAuth callback code for JWT tokens. */
  async handleAuthCallback(code: string): Promise<void> {
    const body: ExchangeCodeRequest = { code };
    const tokens = await firstValueFrom(
      this.http.post<TokenResponse>(`${this.base}/api/auth/exchange-code`, body)
    );
    this.handleTokens(tokens);
  }

  /** Tokens received outside a sign-in: a changed password ends the session it was changed in. */
  replaceSession(tokens: TokenResponse): void {
    this.handleTokens(tokens);
  }

  /** Request a password reset email. */
  async forgotPassword(email: string): Promise<void> {
    const body: ForgotPasswordRequest = { email };
    await firstValueFrom(
      this.http.post(`${this.base}/api/auth/forgot-password`, body)
    );
  }

  /** Reset password with a token. */
  async resetPassword(email: string, token: string, newPassword: string): Promise<void> {
    const body: ResetPasswordRequest = { email, token, newPassword };
    await firstValueFrom(
      this.http.post(`${this.base}/api/auth/reset-password`, body)
    );
  }

  /** Log out – clear local state, then revoke the refresh token. */
  async logout(): Promise<void> {
    const refreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
    this.clearSession();
    this.router.navigate(['/login']);
    if (refreshToken) await this.revoke(refreshToken);
  }

  private async revoke(refreshToken: string): Promise<void> {
    try {
      await firstValueFrom(this.http.post(`${this.base}/api/auth/revoke`, { refreshToken }));
    } catch {
      // Best-effort revocation
    }
  }

  /** Check if the user has a specific permission. */
  hasPermission(code: string): boolean {
    return this.permissions().includes(code);
  }

  /** Get the stored access token (used by the HTTP interceptor). */
  getAccessToken(): string | null {
    return localStorage.getItem(ACCESS_TOKEN_KEY);
  }

  /** Attempt to refresh the access token. Returns true on success. Demands at the same time share one request. */
  refreshAccessToken(): Promise<boolean> {
    return this.refreshing ??= this.renewInTurn().finally(() => this.refreshing = null);
  }

  /** The tabs share one session: the first renews it, the others take what it got. */
  private async renewInTurn(): Promise<boolean> {
    const before = localStorage.getItem(REFRESH_TOKEN_KEY);
    const renew  = async () =>
      localStorage.getItem(REFRESH_TOKEN_KEY) !== before && this.takeStoredSession() || await this.askNewTokens();
    return navigator.locks ? await navigator.locks.request(REFRESH_LOCK, renew) : await renew();
  }

  private async askNewTokens(): Promise<boolean> {
    const refreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
    if (!refreshToken) return false;
    // While the answer was on its way: signed out, signed in again or renewed, here or in another tab.
    const replaced = () => localStorage.getItem(REFRESH_TOKEN_KEY) !== refreshToken;

    try {
      const tokens = await firstValueFrom(
        this.http.post<TokenResponse>(`${this.base}/api/auth/refresh`, { refreshToken })
      );
      // A browser may show what another tab stored only after this renewal left. The server cancelled that
      // token when it gave this one, so for the same account the answer just received is the good one.
      if (replaced() && this.decodeToken(tokens.accessToken)?.sub !== this.decodeToken(this.getAccessToken() ?? '')?.sub) {
        void this.revoke(tokens.refreshToken);
        return this.takeStoredSession();
      }
      this.handleTokens(tokens);
      return true;
    } catch (err) {
      if (replaced()) return this.takeStoredSession();
      // Only a refusal ends the session: a server that is down, slow or busy says nothing about it.
      if ([400, 401, 403].includes((err as HttpErrorResponse).status)) this.clearSession();
      return false;
    }
  }

  ngOnDestroy(): void {
    window.removeEventListener('storage', this.onOtherTab);
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  private handleTokens(tokens: TokenResponse): void {
    localStorage.setItem(ACCESS_TOKEN_KEY, tokens.accessToken);
    localStorage.setItem(TOKEN_EXPIRY_KEY, tokens.expiresAt);
    localStorage.setItem(REFRESH_TOKEN_KEY, tokens.refreshToken);   // last: the other tabs read all three when it changes

    const payload = this.decodeToken(tokens.accessToken);
    if (payload) {
      this._user.set(this.toUser(payload));
    }

    this.scheduleRefresh(tokens.expiresAt);
  }

  /** Another tab signed in, renewed the session or signed out. */
  private readonly onOtherTab = (e: StorageEvent): void => {
    if (e.key !== REFRESH_TOKEN_KEY && e.key !== null) return;
    if (localStorage.getItem(REFRESH_TOKEN_KEY)) this.takeStoredSession();
    else if (this.isLoggedIn()) {
      this.clearSession();
      this.router.navigate(['/login']);
    }
  };

  /** Takes the session another tab stored. False when there is none, or an expired one. */
  private takeStoredSession(): boolean {
    const payload = this.decodeToken(this.getAccessToken() ?? '');
    if (!payload || Date.now() >= payload.exp * 1000) return false;
    this._user.set(this.toUser(payload));
    this.scheduleRefresh(localStorage.getItem(TOKEN_EXPIRY_KEY) ?? new Date(payload.exp * 1000).toISOString());
    return true;
  }

  private async restoreSession(): Promise<void> {
    const token = localStorage.getItem(ACCESS_TOKEN_KEY);
    if (!token) return;

    const payload = this.decodeToken(token);
    if (!payload) {
      this.clearSession();
      return;
    }

    // Check expiry
    const expMs = payload.exp * 1000;
    if (Date.now() >= expMs) {
      // Token expired – try refresh
      await this.refreshAccessToken();
      return;
    }

    this._user.set(this.toUser(payload));

    const expiresAt = localStorage.getItem(TOKEN_EXPIRY_KEY);
    if (expiresAt) this.scheduleRefresh(expiresAt);
  }

  private clearSession(): void {
    localStorage.removeItem(ACCESS_TOKEN_KEY);
    localStorage.removeItem(REFRESH_TOKEN_KEY);
    localStorage.removeItem(TOKEN_EXPIRY_KEY);
    this._user.set(null);
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  private scheduleRefresh(expiresAt: string): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);

    const expiresMs = new Date(expiresAt).getTime();
    // Refresh 60 seconds before expiry
    const refreshAt = expiresMs - Date.now() - 60_000;
    if (refreshAt > 0) {
      this.refreshTimer = setTimeout(() => this.refreshAccessToken(), refreshAt);
    }
  }

  private decodeToken(token: string): JwtPayload | null {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const payload = JSON.parse(decodeJwtSegment(parts[1]));
      return payload as JwtPayload;
    } catch {
      return null;
    }
  }

  private toUser(payload: JwtPayload): AuthUser {
    return {
      id:          payload.sub,
      username:    payload.username,
      email:       payload.email,
      displayName: payload.display_name || null,
      avatarUrl:   payload.avatar_url || null,
      accessLevel: payload.access_level,
      permissions: this.normalizePermissions(payload.permission),
      mustChangePassword: payload.must_change_password === 'true',
    };
  }

  private normalizePermissions(perm: string | string[] | undefined): string[] {
    if (!perm) return [];
    return Array.isArray(perm) ? perm : [perm];
  }
}

/**
 * Decode a JWT segment that is encoded with URL-safe base64 (RFC 7515).
 *
 * Native `atob()` only accepts the standard base64 alphabet — JWT uses the
 * URL-safe variant where `+` is `-`, `/` is `_`, and trailing padding is
 * stripped. A payload containing those characters silently throws
 * `InvalidCharacterError` in atob, masquerading as a malformed token.
 *
 * Also decodes the resulting UTF-8 bytes correctly so non-ASCII claims
 * (e.g. accented display names) round-trip without corruption.
 */
function decodeJwtSegment(segment: string): string {
  const b64 = segment
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(segment.length / 4) * 4, '=');
  const binary = atob(b64);
  // Reinterpret the byte string as UTF-8 so multi-byte characters survive.
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

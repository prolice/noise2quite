import { Injectable, inject, OnDestroy } from '@angular/core';
import { Router } from '@angular/router';
import { MsalBroadcastService, MsalService } from '@azure/msal-angular';
import {
  AccountInfo,
  AuthenticationResult,
  EventMessage,
  EventType,
  InteractionStatus,
  RedirectRequest,
} from '@azure/msal-browser';
import {
  BehaviorSubject,
  Observable,
  Subject,
  filter,
  map,
  takeUntil,
} from 'rxjs';
import { environment } from '../../../environments/environment';

export interface AuthUser {
  name:     string | null;
  email:    string | null;
  username: string;         // UPN / preferred_username claim
  homeAccountId: string;
}

/**
 * AuthService
 *
 * Thin wrapper around MSAL that exposes:
 *   isLoggedIn$   – true when an account is active
 *   currentUser$  – typed AuthUser or null
 *   login()       – triggers Entra External ID redirect
 *   logout()      – clears session and redirects
 *   getToken()    – silently acquires an access token for the API scope
 */
@Injectable({ providedIn: 'root' })
export class AuthService implements OnDestroy {

  private readonly msal      = inject(MsalService);
  private readonly broadcast = inject(MsalBroadcastService);
  private readonly router    = inject(Router);

  private readonly _destroy$ = new Subject<void>();

  private readonly _user$ = new BehaviorSubject<AuthUser | null>(null);
  readonly currentUser$: Observable<AuthUser | null> = this._user$.asObservable();
  readonly isLoggedIn$:  Observable<boolean>         = this._user$.pipe(map(u => u !== null));

  constructor() {
    // Initialise once MSAL has handled any redirect response
    this.msal.instance.initialize().then(() => {
      this.msal.instance.handleRedirectPromise().then(result => {
        if (result) this.onAuthResult(result);
        this.syncAccount();
      });
    });

    // Keep user state in sync with MSAL events
    this.broadcast.msalSubject$
      .pipe(
        filter((e: EventMessage) =>
          e.eventType === EventType.LOGIN_SUCCESS   ||
          e.eventType === EventType.ACQUIRE_TOKEN_SUCCESS ||
          e.eventType === EventType.LOGOUT_SUCCESS
        ),
        takeUntil(this._destroy$)
      )
      .subscribe((e: EventMessage) => {
        if (e.eventType === EventType.LOGOUT_SUCCESS) {
          this._user$.next(null);
        } else {
          const result = e.payload as AuthenticationResult;
          if (result?.account) this.setAccount(result.account);
        }
      });

    // Also sync when interaction completes (handles page-load token acquisition)
    this.broadcast.inProgress$
      .pipe(
        filter(s => s === InteractionStatus.None),
        takeUntil(this._destroy$)
      )
      .subscribe(() => this.syncAccount());
  }

  // ─── Public API ─────────────────────────────────────────────────────────────

  get isLoggedIn(): boolean { return this._user$.value !== null; }
  get currentUser(): AuthUser | null { return this._user$.value; }

  /** Redirect to Entra External ID sign-in / sign-up page. */
  login(): void {
    const request: RedirectRequest = {
      scopes: ['openid', 'profile', 'email', environment.auth.apiScope],
    };
    this.msal.loginRedirect(request);
  }

  /** Clear the MSAL session and redirect to the public map. */
  logout(): void {
    this.msal.logoutRedirect({ postLogoutRedirectUri: environment.auth.redirectUri });
  }

  /**
   * Silently acquires a fresh access token for the API scope.
   * Returns null if the user is not logged in or the request fails.
   */
  async getToken(): Promise<string | null> {
    const account = this.msal.instance.getActiveAccount();
    if (!account) return null;

    try {
      const result = await this.msal.instance.acquireTokenSilent({
        scopes:  [environment.auth.apiScope],
        account,
      });
      return result.accessToken;
    } catch {
      // Silent acquisition failed (expired refresh token, consent required…)
      // Trigger interactive flow.
      this.msal.acquireTokenRedirect({ scopes: [environment.auth.apiScope] });
      return null;
    }
  }

  ngOnDestroy(): void {
    this._destroy$.next();
    this._destroy$.complete();
  }

  // ─── Private ────────────────────────────────────────────────────────────────

  private onAuthResult(result: AuthenticationResult): void {
    if (result.account) {
      this.msal.instance.setActiveAccount(result.account);
    }
  }

  private syncAccount(): void {
    const accounts = this.msal.instance.getAllAccounts();
    if (accounts.length === 0) {
      this._user$.next(null);
      return;
    }
    // Pick the active account or the first one
    const account = this.msal.instance.getActiveAccount() ?? accounts[0];
    this.msal.instance.setActiveAccount(account);
    this.setAccount(account);
  }

  private setAccount(account: AccountInfo): void {
    this._user$.next({
      name:          account.name             ?? null,
      email:         (account.idTokenClaims?.['email'] as string) ?? null,
      username:      account.username,
      homeAccountId: account.homeAccountId,
    });
  }
}


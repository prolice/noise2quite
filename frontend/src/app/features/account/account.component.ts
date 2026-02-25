import { Component, inject, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { AuthService } from '../../core/auth/auth.service';
import { environment } from '../../../environments/environment';

interface UserProfile {
  sub:   string;
  name:  string | null;
  email: string | null;
}

/**
 * AccountComponent – protected page, requires authentication.
 * Demonstrates calling a protected API endpoint with a Bearer token.
 */
@Component({
  selector: 'app-account',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="account-page">
      <div class="account-card">

        <div class="account-card__header">
          <span class="account-card__avatar">👤</span>
          <div>
            <h1 class="account-card__title">My Account</h1>
            <p class="account-card__sub">Authenticated via Microsoft Entra External ID</p>
          </div>
        </div>

        <!-- Local MSAL claims -->
        @if (auth.currentUser; as user) {
          <dl class="account-card__dl">
            <dt>Name</dt>    <dd>{{ user.name ?? '—' }}</dd>
            <dt>Email</dt>   <dd>{{ user.email ?? '—' }}</dd>
            <dt>Username</dt><dd>{{ user.username }}</dd>
          </dl>
        }

        <hr class="account-card__divider"/>

        <!-- Server-side profile from GET /api/user/profile -->
        <h2 class="account-card__section">API Profile</h2>
        @if (loadingProfile()) {
          <p class="account-card__loading">Loading…</p>
        } @else if (profile()) {
          <dl class="account-card__dl">
            <dt>Sub</dt>   <dd class="account-card__mono">{{ profile()!.sub }}</dd>
            <dt>Name</dt>  <dd>{{ profile()!.name ?? '—' }}</dd>
            <dt>Email</dt> <dd>{{ profile()!.email ?? '—' }}</dd>
          </dl>
        } @else if (profileError()) {
          <p class="account-card__error">⚠ {{ profileError() }}</p>
        }

        <div class="account-card__actions">
          <button class="account-card__btn account-card__btn--back"
                  (click)="goToMap()">← Back to map</button>
          <button class="account-card__btn account-card__btn--logout"
                  (click)="auth.logout()">Sign out</button>
        </div>

      </div>
    </div>
  `,
  styles: [`
    .account-page {
      min-height: 100vh;
      background: #f1f5f9;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1.5rem;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    }
    .account-card {
      background: #fff;
      border-radius: 14px;
      box-shadow: 0 4px 24px rgba(0,0,0,0.10);
      padding: 2rem;
      width: 100%;
      max-width: 440px;

      &__header {
        display: flex;
        align-items: center;
        gap: 1rem;
        margin-bottom: 1.25rem;
      }
      &__avatar {
        font-size: 2.5rem;
        width: 56px;
        height: 56px;
        border-radius: 50%;
        background: #eff6ff;
        border: 2px solid #bfdbfe;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      &__title { font-size: 1.2rem; font-weight: 700; color: #111827; margin: 0; }
      &__sub   { font-size: 0.78rem; color: #6b7280; margin: 0.15rem 0 0; }

      &__section {
        font-size: 0.85rem;
        font-weight: 600;
        color: #374151;
        margin: 0 0 0.6rem;
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }

      &__dl {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 0.3rem 1rem;
        margin: 0 0 1rem;

        dt { font-size: 0.75rem; font-weight: 600; color: #6b7280; white-space: nowrap; }
        dd { font-size: 0.82rem; color: #111827; margin: 0; word-break: break-all; }
      }
      &__mono { font-family: 'Cascadia Code', monospace; font-size: 0.72rem; }

      &__divider { border: none; border-top: 1px solid #f1f5f9; margin: 1rem 0; }

      &__loading { font-size: 0.8rem; color: #6b7280; }
      &__error   { font-size: 0.8rem; color: #dc2626; }

      &__actions {
        display: flex;
        gap: 0.75rem;
        margin-top: 1.5rem;
        justify-content: flex-end;
      }
      &__btn {
        border: none;
        border-radius: 8px;
        padding: 0.5rem 1rem;
        font-size: 0.82rem;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.15s;

        &--back   { background: #f1f5f9; color: #374151;
                    &:hover { background: #e2e8f0; } }
        &--logout { background: #fee2e2; color: #dc2626;
                    &:hover { background: #fecaca; } }
      }
    }
  `],
})
export class AccountComponent implements OnInit {
  readonly auth          = inject(AuthService);
  private  readonly http = inject(HttpClient);
  private  readonly router = inject(Router);

  readonly loadingProfile = signal(true);
  readonly profile        = signal<UserProfile | null>(null);
  readonly profileError   = signal<string | null>(null);

  ngOnInit(): void {
    this.http.get<UserProfile>(`${environment.apiBaseUrl}/api/user/profile`)
      .subscribe({
        next:  p  => { this.profile.set(p); this.loadingProfile.set(false); },
        error: () => {
          this.profileError.set('Could not load profile from API.');
          this.loadingProfile.set(false);
        },
      });
  }

  goToMap(): void { this.router.navigate(['/map']); }
}


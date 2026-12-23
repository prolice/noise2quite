import { Component, inject, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';

/**
 * Handles OAuth redirect callbacks.
 * Reads ?code= or ?error= from the URL fragment and processes accordingly.
 */
@Component({
  selector: 'app-auth-callback',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="auth-page">
      <div class="auth-card">
        @if (error()) {
          <h1 class="auth-card__title">Authentication Failed</h1>
          <div class="auth-card__error">{{ error() }}</div>
          <button class="auth-card__btn auth-card__btn--primary" (click)="goToLogin()">
            Back to Login
          </button>
        } @else {
          <h1 class="auth-card__title">Signing you in…</h1>
          <p class="auth-card__subtitle">Please wait while we complete authentication.</p>
        }
      </div>
    </div>
  `,
  styles: [`
    @use '../../auth/auth-shared' as *;
  `],
})
export class AuthCallbackComponent implements OnInit {
  private readonly route  = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly auth   = inject(AuthService);

  error = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    const params = this.route.snapshot.queryParams;

    if (params['error']) {
      const errorMap: Record<string, string> = {
        external_login_failed:  'External login failed. Please try again.',
        account_creation_failed: 'Could not create your account. Please try again.',
        provider_unavailable:    'This sign-in method is not available.',
        email_already_used:      'An account already uses this email address. Sign in with its password.',
        account_disabled:        'Your account has been disabled. Contact support.',
      };
      this.error.set(errorMap[params['error']] ?? `Authentication error: ${params['error']}`);
      return;
    }

    const code = params['code'];
    if (!code) {
      this.error.set('No authentication code received.');
      return;
    }

    try {
      await this.auth.handleAuthCallback(code);
      this.router.navigate(['/map']);
    } catch {
      this.error.set('Failed to complete authentication. Please try again.');
    }
  }

  goToLogin(): void {
    this.router.navigate(['/login']);
  }
}


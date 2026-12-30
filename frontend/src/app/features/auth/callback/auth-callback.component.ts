import { Component, inject, OnInit, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { TextPipe, tr } from '../../../core/i18n/i18n';

/**
 * Handles OAuth redirect callbacks.
 * Reads ?code= or ?error= from the URL fragment and processes accordingly.
 */
@Component({
  selector: 'app-auth-callback',
  standalone: true,
  imports: [CommonModule, TextPipe],
  template: `
    <div class="auth-page">
      <div class="auth-card">
        @if (error()) {
          <h1 class="auth-card__title">{{ 'Authentication Failed' | t }}</h1>
          <div class="auth-card__error">{{ error() }}</div>
          <button class="auth-card__btn auth-card__btn--primary" (click)="goToLogin()">
            {{ 'Back to Login' | t }}
          </button>
        } @else {
          <h1 class="auth-card__title">{{ 'Signing you in…' | t }}</h1>
          <p class="auth-card__subtitle">{{ 'Please wait while we complete authentication.' | t }}</p>
        }
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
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
        external_login_failed:  tr('External login failed. Please try again.'),
        account_creation_failed: tr('Could not create your account. Please try again.'),
        provider_unavailable:    tr('This sign-in method is not available.'),
        email_already_used:      tr('An account already uses this email address. Sign in with its password.'),
        email_missing:           tr('This service did not give your email address, which an account needs. Create an account with your address and a password.'),
        account_disabled:        tr('Your account has been disabled. Contact support.'),
      };
      this.error.set(errorMap[params['error']] ?? tr('Authentication error: {0}', params['error']));
      return;
    }

    const code = params['code'];
    if (!code) {
      this.error.set(tr('No authentication code received.'));
      return;
    }

    try {
      if (await this.auth.handleAuthCallback(code)) this.auth.openRequestedPage();
      else this.goToLogin();   // asks for the code
    } catch {
      this.error.set(tr('Failed to complete authentication. Please try again.'));
    }
  }

  goToLogin(): void {
    this.router.navigate(['/login']);
  }
}


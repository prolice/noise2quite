import { Component, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { refusalMessage } from '../../../core/services/refusal-message';

@Component({
  selector: 'app-reset-password',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  template: `
    <div class="auth-page">
      <div class="auth-card">
        <h1 class="auth-card__title">Reset Password</h1>
        <p class="auth-card__subtitle">Enter your new password</p>

        @if (errorMsg()) {
          <div class="auth-card__error">{{ errorMsg() }}</div>
        }
        @if (successMsg()) {
          <div class="auth-card__success">{{ successMsg() }}</div>
          <div class="auth-card__links">
            <a routerLink="/login">Go to Sign In</a>
          </div>
        } @else {
          <form (ngSubmit)="onSubmit()" class="auth-card__form">
            <label class="auth-card__label">
              Email
              <input type="email"
                     [(ngModel)]="email"
                     name="email"
                     required
                     autocomplete="email"
                     class="auth-card__input" />
            </label>

            <label class="auth-card__label">
              New Password
              <input type="password"
                     [(ngModel)]="newPassword"
                     name="newPassword"
                     required
                     minlength="8"
                     autocomplete="new-password"
                     class="auth-card__input"
                     placeholder="Min. 8 characters" />
            </label>

            <label class="auth-card__label">
              Confirm New Password
              <input type="password"
                     [(ngModel)]="confirmPassword"
                     name="confirmPassword"
                     required
                     autocomplete="new-password"
                     class="auth-card__input" />
            </label>

            <button type="submit" class="auth-card__btn auth-card__btn--primary" [disabled]="loading()">
              {{ loading() ? 'Resetting…' : 'Reset Password' }}
            </button>
          </form>
        }
      </div>
    </div>
  `,
  styles: [`
    @use '../../auth/auth-shared' as *;
  `],
})
export class ResetPasswordComponent {
  private readonly auth  = inject(AuthService);
  private readonly route = inject(ActivatedRoute);

  email = '';
  newPassword = '';
  confirmPassword = '';
  token = '';
  loading    = signal(false);
  errorMsg   = signal<string | null>(null);
  successMsg = signal<string | null>(null);

  constructor() {
    const params = this.route.snapshot.queryParams;
    this.token = params['token'] ?? '';
    this.email = params['email'] ?? '';
  }

  async onSubmit(): Promise<void> {
    this.errorMsg.set(null);

    if (this.newPassword !== this.confirmPassword) {
      this.errorMsg.set('Passwords do not match.');
      return;
    }

    this.loading.set(true);
    try {
      await this.auth.resetPassword(this.email, this.token, this.newPassword);
      this.successMsg.set('Your password has been reset successfully.');
    } catch (err: any) {
      this.errorMsg.set(refusalMessage(err, 'Failed to reset password.'));
    } finally {
      this.loading.set(false);
    }
  }
}


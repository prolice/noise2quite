import { Component, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { MIN_PASSWORD_LENGTH } from '../../../core/auth/auth.models';
import { AuthService } from '../../../core/auth/auth.service';
import { refusalMessage } from '../../../core/services/refusal-message';
import { TextPipe, tr } from '../../../core/i18n/i18n';

@Component({
  selector: 'app-reset-password',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, TextPipe],
  template: `
    <div class="auth-page">
      <div class="auth-card">
        <h1 class="auth-card__title">{{ 'Reset Password' | t }}</h1>
        <p class="auth-card__subtitle">{{ 'Enter your new password' | t }}</p>

        @if (errorMsg()) {
          <div class="auth-card__error">{{ errorMsg() }}</div>
        }
        @if (successMsg()) {
          <div class="auth-card__success">{{ successMsg() }}</div>
          <div class="auth-card__links">
            <a routerLink="/login">{{ 'Go to Sign In' | t }}</a>
          </div>
        } @else {
          <form (ngSubmit)="onSubmit()" class="auth-card__form">
            <label class="auth-card__label">
              {{ 'Email' | t }}
              <input type="email"
                     [(ngModel)]="email"
                     name="email"
                     required
                     autocomplete="email"
                     class="auth-card__input" />
            </label>

            <label class="auth-card__label">
              {{ 'New Password' | t }}
              <input type="password"
                     [(ngModel)]="newPassword"
                     name="newPassword"
                     required
                     minlength="12"
                     autocomplete="new-password"
                     class="auth-card__input"
                     [placeholder]="'Min. 12 characters' | t" />
            </label>

            <label class="auth-card__label">
              {{ 'Confirm New Password' | t }}
              <input type="password"
                     [(ngModel)]="confirmPassword"
                     name="confirmPassword"
                     required
                     autocomplete="new-password"
                     class="auth-card__input" />
            </label>

            <button type="submit" class="auth-card__btn auth-card__btn--primary" [disabled]="loading()">
              {{ (loading() ? 'Resetting…' : 'Reset Password') | t }}
            </button>
          </form>
        }
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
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
      this.errorMsg.set(tr('Passwords do not match.'));
      return;
    }

    if (this.newPassword.length < MIN_PASSWORD_LENGTH) {
      this.errorMsg.set(tr('Password must be at least 12 characters.'));
      return;
    }

    this.loading.set(true);
    try {
      await this.auth.resetPassword(this.email, this.token, this.newPassword);
      this.successMsg.set(tr('Your password has been reset successfully.'));
    } catch (err: any) {
      this.errorMsg.set(refusalMessage(err, tr('Failed to reset password.')));
    } finally {
      this.loading.set(false);
    }
  }
}


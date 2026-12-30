import { Component, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { refusalMessage } from '../../../core/services/refusal-message';
import { TextPipe, tr } from '../../../core/i18n/i18n';

@Component({
  selector: 'app-forgot-password',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, TextPipe],
  template: `
    <div class="auth-page">
      <div class="auth-card">
        <h1 class="auth-card__title">{{ 'Forgot Password' | t }}</h1>
        <p class="auth-card__subtitle">{{ 'Enter your email and we’ll send you a reset link' | t }}</p>

        @if (errorMsg()) {
          <div class="auth-card__error">{{ errorMsg() }}</div>
        }
        @if (successMsg()) {
          <div class="auth-card__success">{{ successMsg() }}</div>
        }

        <form (ngSubmit)="onSubmit()" class="auth-card__form">
          <label class="auth-card__label">
            {{ 'Email' | t }}
            <input type="email"
                   [(ngModel)]="email"
                   name="email"
                   required
                   autocomplete="email"
                   class="auth-card__input"
                   [placeholder]="'you@example.com' | t" />
          </label>

          <button type="submit" class="auth-card__btn auth-card__btn--primary" [disabled]="loading()">
            {{ (loading() ? 'Sending…' : 'Send Reset Link') | t }}
          </button>
        </form>

        <div class="auth-card__links">
          <a routerLink="/login">{{ 'Back to Sign In' | t }}</a>
        </div>
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    @use '../../auth/auth-shared' as *;
  `],
})
export class ForgotPasswordComponent {
  private readonly auth = inject(AuthService);

  email = '';
  loading    = signal(false);
  errorMsg   = signal<string | null>(null);
  successMsg = signal<string | null>(null);

  async onSubmit(): Promise<void> {
    this.errorMsg.set(null);
    this.successMsg.set(null);
    this.loading.set(true);

    try {
      await this.auth.forgotPassword(this.email);
      this.successMsg.set(tr('If an account with that email exists, a reset link has been sent.'));
    } catch (err) {
      this.errorMsg.set(refusalMessage(err, tr('Something went wrong. Please try again.')));
    } finally {
      this.loading.set(false);
    }
  }
}


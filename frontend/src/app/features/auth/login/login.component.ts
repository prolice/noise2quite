import { Component, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { TextPipe, tr } from '../../../core/i18n/i18n';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, TextPipe],
  template: `
    <div class="auth-page">
      <div class="auth-card">
        <h1 class="auth-card__title">{{ 'Sign In' | t }}</h1>
        <p class="auth-card__subtitle">{{ 'Welcome back to Noise2Quite' | t }}</p>

        @if (errorMsg()) {
          <div class="auth-card__error">{{ errorMsg() }}</div>
        }

        <form (ngSubmit)="onLogin()" class="auth-card__form">
          <label class="auth-card__label">
            {{ 'Email or Username' | t }}
            <input type="text"
                   [(ngModel)]="emailOrUsername"
                   name="emailOrUsername"
                   required
                   autocomplete="username"
                   class="auth-card__input"
                   [placeholder]="'you@example.com' | t" />
          </label>

          <label class="auth-card__label">
            {{ 'Password' | t }}
            <input type="password"
                   [(ngModel)]="password"
                   name="password"
                   required
                   autocomplete="current-password"
                   class="auth-card__input"
                   placeholder="••••••••" />
          </label>

          <button type="submit" class="auth-card__btn auth-card__btn--primary" [disabled]="loading()">
            {{ (loading() ? 'Signing in…' : 'Sign In') | t }}
          </button>
        </form>

        <div class="auth-card__divider"><span>{{ 'or continue with' | t }}</span></div>

        <div class="auth-card__social">
          <button class="auth-card__social-btn auth-card__social-btn--google"
                  (click)="socialLogin('google')">
            <span>🔵</span> Google
          </button>
          <button class="auth-card__social-btn auth-card__social-btn--facebook"
                  (click)="socialLogin('facebook')">
            <span>🔷</span> Facebook
          </button>
          <button class="auth-card__social-btn auth-card__social-btn--twitter"
                  (click)="socialLogin('twitter')">
            <span>🐦</span> X (Twitter)
          </button>
        </div>

        <div class="auth-card__links">
          <a routerLink="/forgot-password">{{ 'Forgot password?' | t }}</a>
          <span>·</span>
          <a routerLink="/register" queryParamsHandling="preserve">{{ 'Create account' | t }}</a>
        </div>

        <div class="auth-card__back">
          <a routerLink="/map">← {{ 'Back to map' | t }}</a>
        </div>
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    @use 'auth-shared' as *;
  `],
})
export class LoginComponent {
  private readonly auth = inject(AuthService);

  emailOrUsername = '';
  password = '';
  loading  = signal(false);
  errorMsg = signal<string | null>(null);

  async onLogin(): Promise<void> {
    this.errorMsg.set(null);
    this.loading.set(true);
    try {
      await this.auth.login(this.emailOrUsername, this.password);
    } catch (err: any) {
      this.errorMsg.set(
        err?.status === 401 ? tr('Invalid credentials. After five failures, wait 15 minutes before you try again.')
        : err?.status === 429 ? tr('Too many attempts. Wait a minute and try again.')
        : err?.error?.error ?? err?.error?.title ?? tr('Sign-in failed. Please try again.'));
      this.loading.set(false);
    }
  }

  socialLogin(provider: 'google' | 'facebook' | 'twitter'): void {
    this.auth.loginWithProvider(provider);
  }
}



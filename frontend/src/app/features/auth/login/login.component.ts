import { Component, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { refusalMessage } from '../../../core/services/refusal-message';
import { SocialButtonsComponent } from '../social-buttons.component';
import { TextPipe, tr } from '../../../core/i18n/i18n';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, TextPipe, SocialButtonsComponent],
  template: `
    <div class="auth-page">
      <div class="auth-card">
        <h1 class="auth-card__title">{{ 'Sign In' | t }}</h1>
        <p class="auth-card__subtitle">{{ (auth.codeAsked() ? 'Second step: your code' : 'Welcome back to Noise2Quite') | t }}</p>

        @if (auth.sessionOver() && !auth.codeAsked() && !errorMsg()) {
          <p class="auth-card__subtitle" role="status">{{ 'Your session is over. Sign in again.' | t }}</p>
        }

        @if (errorMsg()) {
          <div class="auth-card__error">{{ errorMsg() }}</div>
        }

        @if (auth.codeAsked()) {
          <form (ngSubmit)="onCode()" class="auth-card__form">
            <label class="auth-card__label">
              {{ 'Code of the application on your phone, or a recovery code' | t }}
              <input type="text"
                     [(ngModel)]="code"
                     name="code"
                     required
                     autocomplete="one-time-code"
                     autocapitalize="none"
                     spellcheck="false"
                     maxlength="20"
                     autofocus
                     class="auth-card__input" />
            </label>
            <button type="submit" class="auth-card__btn auth-card__btn--primary" [disabled]="loading() || !code">
              {{ (loading() ? 'Signing in…' : 'Sign In') | t }}
            </button>
            <button type="button" class="auth-card__btn auth-card__btn--secondary" (click)="restart()">{{ 'Start again' | t }}</button>
          </form>
        } @else {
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

          <app-social-buttons />

          <div class="auth-card__links">
            <a routerLink="/forgot-password">{{ 'Forgot password?' | t }}</a>
            <span>·</span>
            <a routerLink="/register" queryParamsHandling="preserve">{{ 'Create account' | t }}</a>
          </div>
        }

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
  readonly auth = inject(AuthService);

  emailOrUsername = '';
  password = '';
  code = '';
  loading  = signal(false);
  errorMsg = signal<string | null>(null);

  async onLogin(): Promise<void> {
    await this.send(() => this.auth.login(this.emailOrUsername, this.password), err =>
      err?.status === 401 ? tr('Invalid credentials. After five failures, wait 15 minutes before you try again.')
      : err?.status === 429 ? tr('Too many attempts. Wait a minute and try again.')
      : err?.error?.error ?? err?.error?.title ?? tr('Sign-in failed. Please try again.'));
    this.password = '';
  }

  async onCode(): Promise<void> {
    await this.send(() => this.auth.sendCode(this.code), err => {
      if (err?.status !== 401) return refusalMessage(err, tr('Sign-in failed. Please try again.'));
      this.auth.forgetCode();
      return tr('The time to type the code is over. Sign in again.');
    });
    this.code = '';
  }

  restart(): void {
    this.auth.forgetCode();
    this.errorMsg.set(null);
    this.code = '';
  }

  private async send(ask: () => Promise<void>, explain: (err: any) => string): Promise<void> {
    if (this.loading()) return;
    this.errorMsg.set(null);
    this.loading.set(true);
    try { await ask(); } catch (err) { this.errorMsg.set(explain(err)); } finally { this.loading.set(false); }
  }
}

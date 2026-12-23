import { Component, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { refusalMessage } from '../../../core/services/refusal-message';

@Component({
  selector: 'app-register',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  template: `
    <div class="auth-page">
      <div class="auth-card">
        <h1 class="auth-card__title">Create Account</h1>
        <p class="auth-card__subtitle">Join Noise2Quite</p>

        @if (errorMsg()) {
          <div class="auth-card__error">{{ errorMsg() }}</div>
        }

        <form (ngSubmit)="onRegister()" class="auth-card__form">
          <label class="auth-card__label">
            Email
            <input type="email"
                   [(ngModel)]="email"
                   name="email"
                   required
                   autocomplete="email"
                   class="auth-card__input"
                   placeholder="you@example.com" />
          </label>

          <label class="auth-card__label">
            Username
            <input type="text"
                   [(ngModel)]="username"
                   name="username"
                   required
                   minlength="3"
                   autocomplete="username"
                   class="auth-card__input"
                   placeholder="Choose a username" />
          </label>

          <label class="auth-card__label">
            Display Name (optional)
            <input type="text"
                   [(ngModel)]="displayName"
                   name="displayName"
                   class="auth-card__input"
                   placeholder="How should we call you?" />
          </label>

          <label class="auth-card__label">
            Password
            <input type="password"
                   [(ngModel)]="password"
                   name="password"
                   required
                   minlength="8"
                   autocomplete="new-password"
                   class="auth-card__input"
                   placeholder="Min. 8 characters" />
          </label>

          <label class="auth-card__label">
            Confirm Password
            <input type="password"
                   [(ngModel)]="confirmPassword"
                   name="confirmPassword"
                   required
                   autocomplete="new-password"
                   class="auth-card__input"
                   placeholder="Repeat password" />
          </label>

          <button type="submit" class="auth-card__btn auth-card__btn--primary" [disabled]="loading()">
            {{ loading() ? 'Creating…' : 'Create Account' }}
          </button>
        </form>

        <div class="auth-card__divider"><span>or sign up with</span></div>

        <div class="auth-card__social">
          <button class="auth-card__social-btn" (click)="socialLogin('google')">
            <span>🔵</span> Google
          </button>
          <button class="auth-card__social-btn" (click)="socialLogin('facebook')">
            <span>🔷</span> Facebook
          </button>
          <button class="auth-card__social-btn" (click)="socialLogin('twitter')">
            <span>🐦</span> X (Twitter)
          </button>
        </div>

        <div class="auth-card__links">
          <a routerLink="/login" queryParamsHandling="preserve">Already have an account? Sign In</a>
        </div>

        <div class="auth-card__back">
          <a routerLink="/map">← Back to map</a>
        </div>
      </div>
    </div>
  `,
  styles: [`
    @use '../../auth/auth-shared' as *;
  `],
})
export class RegisterComponent {
  private readonly auth = inject(AuthService);

  email = '';
  username = '';
  displayName = '';
  password = '';
  confirmPassword = '';
  loading  = signal(false);
  errorMsg = signal<string | null>(null);

  async onRegister(): Promise<void> {
    this.errorMsg.set(null);

    if (this.password !== this.confirmPassword) {
      this.errorMsg.set('Passwords do not match.');
      return;
    }

    if (this.password.length < 8) {
      this.errorMsg.set('Password must be at least 8 characters.');
      return;
    }

    this.loading.set(true);
    try {
      await this.auth.register(
        this.email,
        this.username,
        this.password,
        this.displayName || undefined,
      );
    } catch (err: any) {
      this.errorMsg.set(refusalMessage(err, 'Registration failed.'));
      this.loading.set(false);
    }
  }

  socialLogin(provider: 'google' | 'facebook' | 'twitter'): void {
    this.auth.loginWithProvider(provider);
  }
}


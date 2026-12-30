import { Component, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MIN_PASSWORD_LENGTH } from '../../../core/auth/auth.models';
import { AuthService } from '../../../core/auth/auth.service';
import { refusalMessage } from '../../../core/services/refusal-message';
import { SocialButtonsComponent } from '../social-buttons.component';
import { TextPipe, tr } from '../../../core/i18n/i18n';

@Component({
  selector: 'app-register',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, TextPipe, SocialButtonsComponent],
  template: `
    <div class="auth-page">
      <div class="auth-card">
        <h1 class="auth-card__title">{{ 'Create Account' | t }}</h1>
        <p class="auth-card__subtitle">{{ 'Join Noise2Quite' | t }}</p>

        @if (errorMsg()) {
          <div class="auth-card__error">{{ errorMsg() }}</div>
        }

        <form (ngSubmit)="onRegister()" class="auth-card__form">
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

          <label class="auth-card__label">
            {{ 'Username' | t }}
            <input type="text"
                   [(ngModel)]="username"
                   name="username"
                   required
                   minlength="3"
                   autocomplete="username"
                   class="auth-card__input"
                   [placeholder]="'Choose a username' | t" />
          </label>

          <label class="auth-card__label">
            {{ 'Display Name (optional)' | t }}
            <input type="text"
                   [(ngModel)]="displayName"
                   name="displayName"
                   class="auth-card__input"
                   [placeholder]="'How should we call you?' | t" />
          </label>

          <label class="auth-card__label">
            {{ 'Password' | t }}
            <input type="password"
                   [(ngModel)]="password"
                   name="password"
                   required
                   minlength="12"
                   autocomplete="new-password"
                   class="auth-card__input"
                   [placeholder]="'Min. 12 characters' | t" />
          </label>

          <label class="auth-card__label">
            {{ 'Confirm Password' | t }}
            <input type="password"
                   [(ngModel)]="confirmPassword"
                   name="confirmPassword"
                   required
                   autocomplete="new-password"
                   class="auth-card__input"
                   [placeholder]="'Repeat password' | t" />
          </label>

          <button type="submit" class="auth-card__btn auth-card__btn--primary" [disabled]="loading()">
            {{ (loading() ? 'Creating…' : 'Create Account') | t }}
          </button>
        </form>

        <app-social-buttons />

        <p class="auth-card__privacy">{{ 'What we keep about you, and how to erase it:' | t }} <a routerLink="/privacy">{{ 'Privacy' | t }}</a></p>

        <div class="auth-card__links">
          <a routerLink="/login" queryParamsHandling="preserve">{{ 'Already have an account? Sign In' | t }}</a>
        </div>

        <div class="auth-card__back">
          <a routerLink="/map">← {{ 'Back to map' | t }}</a>
        </div>
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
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
      this.errorMsg.set(tr('Passwords do not match.'));
      return;
    }

    if (this.password.length < MIN_PASSWORD_LENGTH) {
      this.errorMsg.set(tr('Password must be at least 12 characters.'));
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
      this.errorMsg.set(refusalMessage(err, tr('Registration failed.')));
      this.loading.set(false);
    }
  }
}


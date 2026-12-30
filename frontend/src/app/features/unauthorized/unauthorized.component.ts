import { Component, ChangeDetectionStrategy } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TextPipe } from '../../core/i18n/i18n';

@Component({
  selector: 'app-unauthorized',
  standalone: true,
  imports: [RouterLink, TextPipe],
  template: `
    <div class="auth-page">
      <div class="auth-card">
        <div style="text-align: center; font-size: 3rem; margin-bottom: 1rem;">🚫</div>
        <h1 class="auth-card__title">{{ 'Access Denied' | t }}</h1>
        <p class="auth-card__subtitle">{{ 'You don’t have permission to access this page.' | t }}</p>
        <div class="auth-card__links">
          <a routerLink="/map">← {{ 'Back to map' | t }}</a>
        </div>
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    @use '../auth/auth-shared' as *;
  `],
})
export class UnauthorizedComponent {}


import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-unauthorized',
  standalone: true,
  imports: [RouterLink],
  template: `
    <div class="auth-page">
      <div class="auth-card">
        <div style="text-align: center; font-size: 3rem; margin-bottom: 1rem;">🚫</div>
        <h1 class="auth-card__title">Access Denied</h1>
        <p class="auth-card__subtitle">You don't have permission to access this page.</p>
        <div class="auth-card__links">
          <a routerLink="/map">← Back to map</a>
        </div>
      </div>
    </div>
  `,
  styles: [`
    @use '../auth/auth-shared' as *;
  `],
})
export class UnauthorizedComponent {}


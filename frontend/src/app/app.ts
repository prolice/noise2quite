import { Component, OnInit, inject } from '@angular/core';
import { RouterOutlet, RouterLink } from '@angular/router';
import { ImageUrlService } from './core/services/image-url.service';
import { AuthService } from './core/auth/auth.service';
import { HasPermissionDirective } from './shared/directives/has-permission.directive';

/**
 * App shell – renders the active route with an optional navigation bar.
 */
@Component({
  selector:    'app-root',
  standalone:  true,
  imports:     [RouterOutlet, RouterLink, HasPermissionDirective],
  template: `
    <!-- Minimal top-right auth controls (shown over the map) -->
    <div class="app-auth-controls">
      @if (auth.isLoggedIn()) {
        <a routerLink="/account" class="app-auth-link">
          {{ auth.currentUser()?.displayName ?? auth.currentUser()?.username }}
        </a>
        <a *appHasPermission="'Feature.ViewAdminPanel'" routerLink="/admin" class="app-auth-link app-auth-link--admin">Admin</a>
        <button class="app-auth-btn app-auth-btn--logout" (click)="auth.logout()">Sign out</button>
      } @else {
        <a routerLink="/login" class="app-auth-link">Sign In</a>
      }
    </div>
    <router-outlet />
  `,
  styles: [`
    :host {
      display: block;
      width:   100%;
      height:  100%;
    }
    .app-auth-controls {
      position: fixed;
      top: 10px;
      right: 10px;
      z-index: 1000;
      display: flex;
      gap: 0.4rem;
      align-items: center;
    }
    .app-auth-link {
      background: rgba(255,255,255,0.92);
      padding: 0.3rem 0.7rem;
      border-radius: 6px;
      font-size: 0.75rem;
      font-weight: 600;
      color: #374151;
      text-decoration: none;
      box-shadow: 0 1px 3px rgba(0,0,0,0.1);
      &:hover { background: #fff; }
      &--admin { color: #92400e; background: rgba(254,243,199,0.92); }
    }
    .app-auth-btn {
      border: none;
      padding: 0.3rem 0.7rem;
      border-radius: 6px;
      font-size: 0.75rem;
      font-weight: 600;
      cursor: pointer;
      &--logout {
        background: rgba(254,226,226,0.92);
        color: #dc2626;
        &:hover { background: #fecaca; }
      }
    }
  `],
})
export class App implements OnInit {
  readonly auth      = inject(AuthService);
  private readonly _imageUrl = inject(ImageUrlService);

  ngOnInit(): void {
    // Publish the image base URL so the splash img src resolves correctly.
    this._imageUrl.injectMetaTag();
  }
}

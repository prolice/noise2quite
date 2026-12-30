import { Component, inject, signal, HostListener, ChangeDetectionStrategy } from '@angular/core';
import { RouterLink, RouterLinkActive, Router } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { ImageUrlService } from '../../../core/services/image-url.service';
import { NavbarActionService } from '../../../core/services/navbar-action.service';
import { HasPermissionDirective } from '../../directives/has-permission.directive';

/**
 * NavbarComponent — global top navigation bar.
 *
 * Provides:
 * - Brand/logo (links to /map)
 * - "Map" primary link
 * - "Tools" dropdown (Sensors, Layers, Settings — delegates to NavbarActionService)
 * - User menu (Account, Admin, Sign out) or Sign In button
 * - Responsive hamburger for mobile
 */
@Component({
  selector: 'app-navbar',
  standalone: true,
  imports: [RouterLink, RouterLinkActive, HasPermissionDirective],
  template: `
    <nav class="navbar" role="navigation" aria-label="Main navigation">
      <!-- ── Brand ────────────────────────────────────────────────── -->
      <a routerLink="/map" class="navbar__brand" aria-label="Home">
        <img class="navbar__logo"
             [src]="imageUrl.logoTransparentUrl"
             alt="Noise2Quite"
             (error)="$any($event.target).style.display = 'none'" />
        <span class="navbar__app-name">Noise2Quite</span>
      </a>

      <!-- ── Hamburger (mobile) ───────────────────────────────────── -->
      <button class="navbar__hamburger"
              [class.navbar__hamburger--open]="mobileOpen()"
              (click)="mobileOpen.set(!mobileOpen())"
              aria-label="Toggle navigation menu"
              [attr.aria-expanded]="mobileOpen()">
        <span></span><span></span><span></span>
      </button>

      <!-- ── Menu ──────────────────────────────────────────────────── -->
      <div class="navbar__menu" [class.navbar__menu--open]="mobileOpen()">

        <!-- Map link -->
        <a routerLink="/map"
           routerLinkActive="navbar__link--active"
           class="navbar__link"
           (click)="closeMobile()">
          🗺 Map
        </a>

        <!-- Tools dropdown -->
        <div class="navbar__dropdown"
             [class.navbar__dropdown--open]="toolsOpen()"
             (click)="$event.stopPropagation()">
          <button class="navbar__link navbar__dropdown-toggle"
                  (click)="toggleDropdown('tools')"
                  aria-haspopup="true"
                  [attr.aria-expanded]="toolsOpen()">
            🛠 Tools <span class="navbar__caret">▾</span>
          </button>
          @if (toolsOpen()) {
            <div class="navbar__dropdown-menu" role="menu">
              <button *appHasPermission="'Feature.ViewVnp'"
                      class="navbar__dropdown-item" role="menuitem"
                      (click)="onToolAction('sensors')">📡 Sensors</button>
              <button *appHasPermission="'Feature.UploadOverlay'"
                      class="navbar__dropdown-item" role="menuitem"
                      (click)="onToolAction('layers')">🗂 Layers</button>
              <button *appHasPermission="'Feature.SavePersonalConfig'"
                      class="navbar__dropdown-item" role="menuitem"
                      (click)="onToolAction('settings')">⚙ Settings</button>
            </div>
          }
        </div>

        <!-- Spacer pushes user menu to right on desktop -->
        <div class="navbar__spacer"></div>

        <!-- Auth section -->
        @if (auth.isLoggedIn()) {
          <!-- User dropdown -->
          <div class="navbar__dropdown navbar__dropdown--right"
               [class.navbar__dropdown--open]="userOpen()"
               (click)="$event.stopPropagation()">
            <button class="navbar__link navbar__dropdown-toggle navbar__user-btn"
                    (click)="toggleDropdown('user')"
                    aria-haspopup="true"
                    [attr.aria-expanded]="userOpen()">
              <span class="navbar__avatar">👤</span>
              <span class="navbar__username">
                {{ auth.currentUser()?.displayName ?? auth.currentUser()?.username }}
              </span>
              <span class="navbar__caret">▾</span>
            </button>
            @if (userOpen()) {
              <div class="navbar__dropdown-menu" role="menu">
                <a routerLink="/account" class="navbar__dropdown-item" role="menuitem"
                   (click)="closeAll()">👤 My Account</a>
                <a *appHasPermission="'Feature.ViewAdminPanel'"
                   routerLink="/admin" class="navbar__dropdown-item navbar__dropdown-item--admin"
                   role="menuitem" (click)="closeAll()">🔧 Admin Panel</a>
                <div class="navbar__dropdown-divider"></div>
                <button class="navbar__dropdown-item navbar__dropdown-item--danger" role="menuitem"
                        (click)="onLogout()">🚪 Sign out</button>
              </div>
            }
          </div>
        } @else {
          <a routerLink="/login" class="navbar__btn navbar__btn--signin" (click)="closeMobile()">
            Sign In
          </a>
        }
      </div>
    </nav>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    /* ── Variables ─────────────────────────────────────────────── */
    :host { display: block; }

    .navbar {
      display: flex;
      align-items: center;
      height: 48px;
      padding: 0 0.75rem;
      background: rgba(15, 23, 42, 0.97);
      backdrop-filter: blur(10px);
      color: #e2e8f0;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      font-size: 0.82rem;
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      z-index: 1100;
      box-shadow: 0 1px 4px rgba(0,0,0,0.25);
    }

    /* Brand */
    .navbar__brand {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      text-decoration: none;
      color: #fff;
      font-weight: 700;
      font-size: 0.95rem;
      flex-shrink: 0;
      margin-right: 1rem;
    }
    .navbar__logo {
      height: 28px;
      width: auto;
      object-fit: contain;
    }
    .navbar__app-name {
      letter-spacing: -0.02em;
    }

    /* Hamburger */
    .navbar__hamburger {
      display: none;
      flex-direction: column;
      justify-content: center;
      gap: 4px;
      width: 32px;
      height: 32px;
      background: none;
      border: none;
      cursor: pointer;
      margin-left: auto;
      padding: 4px;

      span {
        display: block;
        width: 100%;
        height: 2px;
        background: #e2e8f0;
        border-radius: 1px;
        transition: transform 0.2s, opacity 0.2s;
      }

      &--open span:nth-child(1) { transform: rotate(45deg) translate(4px, 4px); }
      &--open span:nth-child(2) { opacity: 0; }
      &--open span:nth-child(3) { transform: rotate(-45deg) translate(4px, -4px); }
    }

    /* Menu container */
    .navbar__menu {
      display: flex;
      align-items: center;
      gap: 0.25rem;
      flex: 1;
    }

    /* Nav links */
    .navbar__link {
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      padding: 0.4rem 0.65rem;
      border-radius: 6px;
      color: #cbd5e1;
      text-decoration: none;
      font-weight: 500;
      font-size: 0.8rem;
      border: none;
      background: none;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.15s, color 0.15s;

      &:hover { background: rgba(255,255,255,0.08); color: #fff; }
      &--active { background: rgba(59,130,246,0.18); color: #93c5fd; }
    }

    /* Dropdown */
    .navbar__dropdown {
      position: relative;
    }
    .navbar__dropdown-toggle .navbar__caret {
      font-size: 0.65rem;
      opacity: 0.6;
      transition: transform 0.2s;
    }
    .navbar__dropdown--open .navbar__caret {
      transform: rotate(180deg);
    }
    .navbar__dropdown-menu {
      position: absolute;
      top: calc(100% + 4px);
      left: 0;
      min-width: 180px;
      background: #1e293b;
      border: 1px solid rgba(255,255,255,0.1);
      border-radius: 8px;
      box-shadow: 0 8px 24px rgba(0,0,0,0.35);
      padding: 0.3rem 0;
      z-index: 1200;
      animation: nb-dropdown-in 0.15s ease;
    }
    .navbar__dropdown--right .navbar__dropdown-menu {
      left: auto;
      right: 0;
    }
    .navbar__dropdown-item {
      display: flex;
      align-items: center;
      gap: 0.4rem;
      width: 100%;
      padding: 0.5rem 0.85rem;
      font-size: 0.8rem;
      color: #e2e8f0;
      background: none;
      border: none;
      text-decoration: none;
      cursor: pointer;
      transition: background 0.12s;

      &:hover { background: rgba(255,255,255,0.07); }
      &--admin { color: #fbbf24; }
      &--danger { color: #f87171; }
    }
    .navbar__dropdown-divider {
      height: 1px;
      background: rgba(255,255,255,0.08);
      margin: 0.25rem 0;
    }

    /* Spacer */
    .navbar__spacer { flex: 1; }

    /* User button */
    .navbar__user-btn {
      gap: 0.4rem;
    }
    .navbar__avatar {
      font-size: 1rem;
    }
    .navbar__username {
      max-width: 120px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    /* Sign-in button */
    .navbar__btn {
      display: inline-flex;
      align-items: center;
      padding: 0.4rem 0.85rem;
      border-radius: 6px;
      font-size: 0.8rem;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
      border: none;
      transition: background 0.15s;

      &--signin {
        background: #2563eb;
        color: #fff;
        &:hover { background: #1d4ed8; }
      }
    }

    /* Animation */
    @keyframes nb-dropdown-in {
      from { opacity: 0; transform: translateY(-4px); }
      to   { opacity: 1; transform: translateY(0); }
    }

    /* ── Responsive ────────────────────────────────────────────── */
    @media (max-width: 768px) {
      .navbar__hamburger { display: flex; }
      .navbar__app-name  { display: none; }

      .navbar__menu {
        display: none;
        flex-direction: column;
        position: absolute;
        top: 48px;
        left: 0;
        right: 0;
        background: rgba(15, 23, 42, 0.98);
        padding: 0.5rem;
        gap: 0.15rem;
        box-shadow: 0 4px 16px rgba(0,0,0,0.3);
        border-top: 1px solid rgba(255,255,255,0.06);

        &--open { display: flex; }
      }
      .navbar__spacer { display: none; }
      .navbar__link { width: 100%; }
      .navbar__dropdown-menu {
        position: static;
        box-shadow: none;
        border: none;
        background: rgba(255,255,255,0.04);
        border-radius: 4px;
        margin-top: 0.15rem;
      }
    }
  `],
})
export class NavbarComponent {
  readonly auth       = inject(AuthService);
  readonly imageUrl   = inject(ImageUrlService);
  private readonly navAction = inject(NavbarActionService);
  private readonly router    = inject(Router);

  readonly mobileOpen = signal(false);
  readonly toolsOpen  = signal(false);
  readonly userOpen   = signal(false);

  toggleDropdown(which: 'tools' | 'user'): void {
    if (which === 'tools') {
      this.toolsOpen.update(v => !v);
      this.userOpen.set(false);
    } else {
      this.userOpen.update(v => !v);
      this.toolsOpen.set(false);
    }
  }

  onToolAction(action: 'sensors' | 'layers' | 'settings'): void {
    // Navigate to map first if not already there
    this.router.navigate(['/map']).then(() => {
      switch (action) {
        case 'sensors':  this.navAction.openSensors(); break;
        case 'layers':   this.navAction.openLayers();  break;
        case 'settings': this.navAction.openSettings(); break;
      }
    });
    this.closeAll();
  }

  onLogout(): void {
    this.closeAll();
    this.auth.logout();
  }

  closeAll(): void {
    this.toolsOpen.set(false);
    this.userOpen.set(false);
    this.mobileOpen.set(false);
  }

  closeMobile(): void {
    this.mobileOpen.set(false);
    this.toolsOpen.set(false);
    this.userOpen.set(false);
  }

  /** Close dropdowns when clicking outside */
  @HostListener('document:click')
  onDocumentClick(): void {
    this.toolsOpen.set(false);
    this.userOpen.set(false);
  }
}


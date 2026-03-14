import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed, ComponentFixture } from '@angular/core/testing';
import { RouterModule } from '@angular/router';
import { NavbarComponent } from './navbar.component';
import { AuthService } from '../../../core/auth/auth.service';
import { ImageUrlService } from '../../../core/services/image-url.service';
import { NavbarActionService } from '../../../core/services/navbar-action.service';
import { Router } from '@angular/router';
import { signal, computed } from '@angular/core';

// ── Mocks ────────────────────────────────────────────────────────────────────

function createMockAuthService(opts: {
  loggedIn?: boolean;
  username?: string;
  displayName?: string;
  permissions?: string[];
} = {}) {
  const user = opts.loggedIn
    ? {
        id: '1',
        username: opts.username ?? 'testuser',
        email: 'test@test.com',
        displayName: opts.displayName ?? 'Test User',
        avatarUrl: null,
        accessLevel: 'Admin',
        permissions: opts.permissions ?? [],
      }
    : null;

  return {
    isLoggedIn: signal(opts.loggedIn ?? false) as any,
    currentUser: signal(user) as any,
    permissions: computed(() => user?.permissions ?? []),
    hasPermission: (code: string) => (user?.permissions ?? []).includes(code),
    logout: vi.fn(),
  };
}

function createMockImageUrlService() {
  return {
    logoTransparentUrl: '/assets/logo.png',
    injectMetaTag: vi.fn(),
  };
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe('NavbarComponent', () => {
  let fixture: ComponentFixture<NavbarComponent>;
  let component: NavbarComponent;
  let authService: ReturnType<typeof createMockAuthService>;
  let navAction: NavbarActionService;
  let mockRouter: Router;

  function setup(authOpts: Parameters<typeof createMockAuthService>[0] = {}) {
    authService = createMockAuthService(authOpts);

    TestBed.configureTestingModule({
      imports: [NavbarComponent, RouterModule.forRoot([])],
      providers: [
        { provide: AuthService, useValue: authService },
        { provide: ImageUrlService, useValue: createMockImageUrlService() },
        NavbarActionService,
      ],
    });

    fixture = TestBed.createComponent(NavbarComponent);
    component = fixture.componentInstance;
    navAction = TestBed.inject(NavbarActionService);
    mockRouter = TestBed.inject(Router) as any;
    fixture.detectChanges();
  }

  // ── Rendering ──────────────────────────────────────────────────────────────

  it('should render brand logo and app name', () => {
    setup();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.navbar__brand')).toBeTruthy();
    expect(el.querySelector('.navbar__app-name')?.textContent).toContain('Noise2Quite');
    expect(el.querySelector('.navbar__logo')).toBeTruthy();
  });

  it('should render Map link', () => {
    setup();
    const el = fixture.nativeElement as HTMLElement;
    const links = Array.from(el.querySelectorAll('.navbar__menu .navbar__link'));
    const mapLink = links.find(l => l.textContent?.includes('Map'));
    expect(mapLink).toBeTruthy();
  });

  it('should render Tools dropdown toggle', () => {
    setup();
    const el = fixture.nativeElement as HTMLElement;
    const toolsBtn = Array.from(el.querySelectorAll('.navbar__dropdown-toggle'))
      .find(b => b.textContent?.includes('Tools'));
    expect(toolsBtn).toBeTruthy();
  });

  // ── Unauthenticated ────────────────────────────────────────────────────────

  it('should show Sign In button when not logged in', () => {
    setup({ loggedIn: false });
    const el = fixture.nativeElement as HTMLElement;
    const signIn = el.querySelector('.navbar__btn--signin');
    expect(signIn).toBeTruthy();
    expect(signIn?.textContent).toContain('Sign In');
  });

  it('should NOT show user menu when not logged in', () => {
    setup({ loggedIn: false });
    const el = fixture.nativeElement as HTMLElement;
    const userBtn = el.querySelector('.navbar__user-btn');
    expect(userBtn).toBeFalsy();
  });

  // ── Authenticated ──────────────────────────────────────────────────────────

  it('should show user menu when logged in', () => {
    setup({ loggedIn: true, displayName: 'Alice' });
    const el = fixture.nativeElement as HTMLElement;
    const userBtn = el.querySelector('.navbar__user-btn');
    expect(userBtn).toBeTruthy();
    expect(userBtn?.textContent).toContain('Alice');
  });

  it('should NOT show Sign In button when logged in', () => {
    setup({ loggedIn: true });
    const el = fixture.nativeElement as HTMLElement;
    const signIn = el.querySelector('.navbar__btn--signin');
    expect(signIn).toBeFalsy();
  });

  // ── Admin link visibility ──────────────────────────────────────────────────

  it('should show Admin Panel in user dropdown when user has ViewAdminPanel permission', () => {
    setup({ loggedIn: true, permissions: ['Feature.ViewAdminPanel'] });
    // Open user dropdown
    component.toggleDropdown('user');
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const adminLink = el.querySelector('.navbar__dropdown-item--admin');
    expect(adminLink).toBeTruthy();
    expect(adminLink?.textContent).toContain('Admin Panel');
  });

  it('should NOT show Admin Panel when user lacks ViewAdminPanel permission', () => {
    setup({ loggedIn: true, permissions: [] });
    component.toggleDropdown('user');
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const adminLink = el.querySelector('.navbar__dropdown-item--admin');
    expect(adminLink).toBeFalsy();
  });

  // ── Dropdown behavior ──────────────────────────────────────────────────────

  it('should toggle Tools dropdown open/closed', () => {
    // Must have all tool permissions to see all three items
    setup({
      loggedIn:    true,
      permissions: ['Feature.ViewVnp', 'Feature.UploadOverlay', 'Feature.SavePersonalConfig'],
    });
    expect(component.toolsOpen()).toBe(false);
    component.toggleDropdown('tools');
    expect(component.toolsOpen()).toBe(true);
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const items = el.querySelectorAll('.navbar__dropdown-item');
    expect(items.length).toBeGreaterThanOrEqual(3);
    expect(items[0]?.textContent).toContain('Sensors');
    expect(items[1]?.textContent).toContain('Layers');
    expect(items[2]?.textContent).toContain('Settings');
  });

  // ── Tools permission-based visibility ─────────────────────────────────────

  it('should show Sensors when user has Feature.ViewVnp', () => {
    setup({ loggedIn: true, permissions: ['Feature.ViewVnp'] });
    component.toggleDropdown('tools');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const items = Array.from(el.querySelectorAll('.navbar__dropdown-item'))
      .map(i => i.textContent?.trim() ?? '');
    expect(items.some(t => t.includes('Sensors'))).toBe(true);
  });

  it('should NOT show Sensors when user lacks Feature.ViewVnp', () => {
    setup({ loggedIn: true, permissions: [] });
    component.toggleDropdown('tools');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const items = Array.from(el.querySelectorAll('.navbar__dropdown-item'))
      .map(i => i.textContent?.trim() ?? '');
    expect(items.some(t => t.includes('Sensors'))).toBe(false);
  });

  it('should show Layers when user has Feature.UploadOverlay', () => {
    setup({ loggedIn: true, permissions: ['Feature.UploadOverlay'] });
    component.toggleDropdown('tools');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const items = Array.from(el.querySelectorAll('.navbar__dropdown-item'))
      .map(i => i.textContent?.trim() ?? '');
    expect(items.some(t => t.includes('Layers'))).toBe(true);
  });

  it('should NOT show Layers when user lacks Feature.UploadOverlay', () => {
    setup({ loggedIn: true, permissions: [] });
    component.toggleDropdown('tools');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const items = Array.from(el.querySelectorAll('.navbar__dropdown-item'))
      .map(i => i.textContent?.trim() ?? '');
    expect(items.some(t => t.includes('Layers'))).toBe(false);
  });

  it('should show Settings when user has Feature.SavePersonalConfig', () => {
    setup({ loggedIn: true, permissions: ['Feature.SavePersonalConfig'] });
    component.toggleDropdown('tools');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const items = Array.from(el.querySelectorAll('.navbar__dropdown-item'))
      .map(i => i.textContent?.trim() ?? '');
    expect(items.some(t => t.includes('Settings'))).toBe(true);
  });

  it('should NOT show Settings when user lacks Feature.SavePersonalConfig', () => {
    setup({ loggedIn: true, permissions: [] });
    component.toggleDropdown('tools');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const items = Array.from(el.querySelectorAll('.navbar__dropdown-item'))
      .map(i => i.textContent?.trim() ?? '');
    expect(items.some(t => t.includes('Settings'))).toBe(false);
  });

  it('should close Tools when opening User dropdown', () => {
    setup({ loggedIn: true });
    component.toggleDropdown('tools');
    expect(component.toolsOpen()).toBe(true);
    component.toggleDropdown('user');
    expect(component.toolsOpen()).toBe(false);
    expect(component.userOpen()).toBe(true);
  });

  it('should close all dropdowns on document click', () => {
    setup({ loggedIn: true });
    component.toggleDropdown('tools');
    component.toggleDropdown('user');
    component.onDocumentClick();
    expect(component.toolsOpen()).toBe(false);
    expect(component.userOpen()).toBe(false);
  });

  // ── NavbarActionService integration ────────────────────────────────────────

  it('should emit openSensors action and navigate to map', async () => {
    setup();
    const navSpy = vi.spyOn(mockRouter, 'navigate').mockResolvedValue(true);
    const spy = vi.fn();
    navAction.openSensors$.subscribe(spy);
    await component.onToolAction('sensors');
    expect(navSpy).toHaveBeenCalledWith(['/map']);
    expect(spy).toHaveBeenCalled();
  });

  it('should emit openLayers action and navigate to map', async () => {
    setup();
    vi.spyOn(mockRouter, 'navigate').mockResolvedValue(true);
    const spy = vi.fn();
    navAction.openLayers$.subscribe(spy);
    await component.onToolAction('layers');
    expect(spy).toHaveBeenCalled();
  });

  it('should emit openSettings action and navigate to map', async () => {
    setup();
    vi.spyOn(mockRouter, 'navigate').mockResolvedValue(true);
    const spy = vi.fn();
    navAction.openSettings$.subscribe(spy);
    await component.onToolAction('settings');
    expect(spy).toHaveBeenCalled();
  });

  // ── Logout ─────────────────────────────────────────────────────────────────

  it('should call auth.logout() on sign out', () => {
    setup({ loggedIn: true });
    component.onLogout();
    expect(authService.logout).toHaveBeenCalled();
  });

  // ── Responsive: hamburger ──────────────────────────────────────────────────

  it('should toggle mobile menu via hamburger', () => {
    setup();
    expect(component.mobileOpen()).toBe(false);
    component.mobileOpen.set(true);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const menu = el.querySelector('.navbar__menu--open');
    expect(menu).toBeTruthy();
  });

  it('should close mobile menu on closeMobile()', () => {
    setup();
    component.mobileOpen.set(true);
    component.closeMobile();
    expect(component.mobileOpen()).toBe(false);
  });

  // ── No duplicate menu entries ──────────────────────────────────────────────

  it('should have no duplicate menu items in Tools dropdown', () => {
    setup({
      loggedIn:    true,
      permissions: ['Feature.ViewVnp', 'Feature.UploadOverlay', 'Feature.SavePersonalConfig'],
    });
    component.toggleDropdown('tools');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const items = Array.from(el.querySelectorAll('.navbar__dropdown-item'))
      .map(i => i.textContent?.trim());
    const unique = [...new Set(items)];
    expect(items.length).toBe(unique.length);
  });
});


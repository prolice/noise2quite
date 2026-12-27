/**
 * The bar of the map (header.topbar), the only navigation bar: its menus and what they hold,
 * the floating windows that the View menu calls back, and the routes behind it.
 */
import { describe, it, expect } from 'vitest';
import { routes } from './app.routes';

// ══════════════════════════════════════════════════════════════════════════════
// 1. Single Topbar Architecture
// ══════════════════════════════════════════════════════════════════════════════
describe('Single Topbar Architecture', () => {

  it('app routes should not contain a direct reference to NavbarComponent path', () => {
    const paths = routes.map(r => r.path);
    expect(paths).not.toContain('navbar');
  });

  it('nav.navbar should not appear at the app-root level (no dedicated navbar route)', () => {
    const hasNavbarRoute = routes.some(r =>
      r.path && r.path.toLowerCase().includes('navbar')
    );
    expect(hasNavbarRoute).toBe(false);
  });

  it('/map route should exist as the primary view (topbar lives here)', () => {
    const mapRoute = routes.find(r => r.path === 'map');
    expect(mapRoute).toBeTruthy();
    expect(mapRoute?.loadChildren).toBeDefined();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 2. Navigation Guard — admin and auth routes
// ══════════════════════════════════════════════════════════════════════════════
describe('Admin Navigation Guard', () => {

  it('/admin route requires ViewAdminPanel permission', () => {
    const adminRoute = routes.find(r => r.path === 'admin');
    expect(adminRoute).toBeTruthy();
    expect(adminRoute?.canMatch).toBeDefined();
    expect(adminRoute?.data?.['permission']).toBe('Feature.ViewAdminPanel');
  });

  it('/account route requires authentication', () => {
    const accountRoute = routes.find(r => r.path === 'account');
    expect(accountRoute).toBeTruthy();
    expect(accountRoute?.canMatch).toBeDefined();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 3. Admin Sub-Routes
// ══════════════════════════════════════════════════════════════════════════════
describe('Admin Sub-Routes', () => {

  it('admin routes must include access-levels route', async () => {
    const { ADMIN_ROUTES } = await import('./features/admin/admin.routes');
    const paths = ADMIN_ROUTES.map(r => r.path);
    expect(paths).toContain('access-levels');
  });

  it('admin routes must include users/:id route', async () => {
    const { ADMIN_ROUTES } = await import('./features/admin/admin.routes');
    const paths = ADMIN_ROUTES.map(r => r.path);
    expect(paths).toContain('users/:id');
  });

  it('access-levels route must require Feature.ManageRoles permission', async () => {
    const { ADMIN_ROUTES } = await import('./features/admin/admin.routes');
    const accessLevelsRoute = ADMIN_ROUTES.find(r => r.path === 'access-levels');
    expect(accessLevelsRoute).toBeTruthy();
    expect(accessLevelsRoute?.canMatch).toBeDefined();
    expect(accessLevelsRoute?.data?.['permission']).toBe('Feature.ManageRoles');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 4. Menus of the bar, and what each one holds
// ══════════════════════════════════════════════════════════════════════════════
const read = async (file: string) => {
  const fs = await import('fs'), path = await import('path');
  return fs.readFileSync(path.resolve(__dirname, 'features/map/components/map', file), 'utf-8').replace(/\r\n/g, '\n');
};
/** The part of the template between the tags of this menu. */
const menu = async (name: string) => {
  const html = await read('map.component.html'), start = html.indexOf(`name="${name}"`);
  expect(start, name).toBeGreaterThan(0);
  return html.slice(start, html.indexOf('</app-bar-menu>', start));
};

describe('Menus of the top bar', () => {
  it.each([
    ['airport',  ['selectAirport(apt)', 'canSwitchAirport()', 'barClock().utc', 'barClock().local']],
    ['mode',     ['setMode(m)']],
    ['view',     ['windows.toggle(w.id)', 'windows.tidy()', 'showAllWindows()', 'trackSelection.open', 'toggleDebug()', 'canUseDebug()',
                  'toggleTraffic(', 'toggleBbox(', 'toggleVnpMarkers(', 'toggleVnpCircles(']],
    ['stations', ['locator.locate(s.id)']],
    ['tools',    ['openVnpConfig()', 'canUseSensors()', 'openOverlayPanel()', 'canUseLayers()', 'openSettings()', 'canUseSettings()']],
    ['user',     ['goToAccount()', 'goToAdmin()', "hasPermission('Feature.ViewAdminPanel')", 'logout()']],
  ])('%s', async (name, actions) => {
    const part = await menu(name);
    for (const action of actions) expect(part).toContain(action);
  });

  it('shows the tools only to those who may use one', async () => {
    expect(await read('map.component.html')).toMatch(/@if \(canUseAnyTool\(\)\) \{\s*<app-bar-menu name="tools"/);
  });

  it('lets visitors sign in, and shows the delay of the live traffic', async () => {
    const html = await read('map.component.html');
    expect(html).toContain('(click)="login()"');
    expect(html).toContain('[attr.aria-label]="\'Traffic controls\' | t"');
  });

  it.each(['openVnpConfig()', 'openOverlayPanel()', 'openSettings()', 'toggleBbox(', 'toggleDebug()'])('%s is in one place only', async action => {
    const html = await read('map.component.html'), bar = html.slice(0, html.indexOf('</header>'));
    expect(bar.split(action).length - 1).toBe(1);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 5. Every floating window can be closed, and called back
// ══════════════════════════════════════════════════════════════════════════════
describe('Floating windows', () => {
  it.each([
    ['coordinates', 'map.component.html'], ['weather', 'map.component.html'], ['legend', 'map.component.html'], ['notice', 'map.component.html'],
    ['flights', '../track-bundle/track-bundle.component.html'], ['replay', '../replay-bar/replay-bar.component.html'],
    ['cameras', '../../three-d/map-3d.component.html'], ['scene', '../../three-d/map-3d.component.html'], ['day', '../../three-d/map-3d.component.html'],
  ])('%s has a button to close it, and hides', async (id, file) => {
    const own = await read(file);
    expect(own).toContain(`windows.close('${id}')`);
    expect(own + await read('map.component.html')).toContain(`windows.shown('${id}')`);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 6. On a small screen, the menus are behind one button
// ══════════════════════════════════════════════════════════════════════════════
describe('Topbar on a small screen', () => {
  it('has a button that opens all the menus', async () => {
    const html = await read('map.component.html');
    expect(html).toContain('class="topbar__burger"');
    expect(html).toContain('aria-controls="topbar-menus"');
    expect(await read('top-bar.scss')).toMatch(/max-width: \$narrow[\s\S]*?topbar__burger \{ display: grid; \}/);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 9. Tools permission signals — present on MapComponent class
// ══════════════════════════════════════════════════════════════════════════════
describe('Tools permission signals — MapComponent source', () => {

  /**
   * We read the TS source to confirm each permission signal is declared.
   * This is a lightweight guard that fails fast when a signal is accidentally
   * removed during future refactoring.
   */
  it('MapComponent source must declare canUseSensors computed signal', async () => {
    const fs   = await import('fs');
    const path = await import('path');
    const src  = fs.readFileSync(
      path.resolve(__dirname, 'features/map/components/map/map.component.ts'),
      'utf-8'
    );
    expect(src).toContain('canUseSensors');
    expect(src).toContain("Feature.ViewVnp");
  });

  it('MapComponent source must declare canUseLayers computed signal', async () => {
    const fs   = await import('fs');
    const path = await import('path');
    const src  = fs.readFileSync(
      path.resolve(__dirname, 'features/map/components/map/map.component.ts'),
      'utf-8'
    );
    expect(src).toContain('canUseLayers');
    expect(src).toContain("Feature.UploadOverlay");
  });

  it('MapComponent source must declare canUseSettings computed signal', async () => {
    const fs   = await import('fs');
    const path = await import('path');
    const src  = fs.readFileSync(
      path.resolve(__dirname, 'features/map/components/map/map.component.ts'),
      'utf-8'
    );
    expect(src).toContain('canUseSettings');
    expect(src).toContain("Feature.SavePersonalConfig");
  });

  it('MapComponent source must declare canUseAnyTool computed signal', async () => {
    const fs   = await import('fs');
    const path = await import('path');
    const src  = fs.readFileSync(
      path.resolve(__dirname, 'features/map/components/map/map.component.ts'),
      'utf-8'
    );
    expect(src).toContain('canUseAnyTool');
  });
});


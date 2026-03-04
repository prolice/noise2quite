import '@angular/compiler';
import { describe, it, expect, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { ImageUrlService } from './image-url.service';

/**
 * Unit tests for ImageUrlService.
 *
 * Verifies that:
 *  - All URL properties are correctly formed (base + path).
 *  - buildUrl() concatenates correctly.
 *  - injectMetaTag() writes/updates the <meta name="n2q-image-base"> tag.
 *  - The path segment always uses the /api/resources/images/ convention,
 *    which is the route forwarded by both the Angular dev proxy and Azure SWA.
 */
describe('ImageUrlService', () => {
  // ── Helpers ─────────────────────────────────────────────────────────────────

  /**
   * Overrides environment.imageBaseUrl in the test module.
   * Because environment is a const import, we use a factory approach:
   * we test the service's behaviour by inspecting the URLs it produces.
   */
  function setup() {
    TestBed.configureTestingModule({});
    return TestBed.inject(ImageUrlService);
  }

  // ── URL shape ────────────────────────────────────────────────────────────────

  it('should be created', () => {
    const svc = setup();
    expect(svc).toBeTruthy();
  });

  it('logoUrl should contain the /api/resources/images/ segment', () => {
    const svc = setup();
    expect(svc.logoUrl).toContain('/api/resources/images/');
    expect(svc.logoUrl).toContain('Noise2Quite-logo.png');
  });

  it('logoTransparentUrl should contain the /api/resources/images/ segment', () => {
    const svc = setup();
    expect(svc.logoTransparentUrl).toContain('/api/resources/images/');
    expect(svc.logoTransparentUrl).toContain('Noise2Quite-logo.transparent.png');
  });

  it('splashUrl should contain the /api/resources/images/ segment', () => {
    const svc = setup();
    expect(svc.splashUrl).toContain('/api/resources/images/');
    expect(svc.splashUrl).toContain('Noise2Quite_splash-screen-webApp-V1.png');
  });

  it('buildUrl() should prepend imageBase and /api/resources/images/', () => {
    const svc = setup();
    const url = svc.buildUrl('some-image.png');
    expect(url).toContain('/api/resources/images/some-image.png');
  });

  it('URLs should not contain double slashes (bad base + leading slash)', () => {
    const svc = setup();
    // dev imageBaseUrl is '' → paths start with /api/...
    // prod imageBaseUrl is 'https://...' → should be 'https://.../api/...'
    // Either way there must be no '//api' or '///'.
    expect(svc.logoUrl).not.toMatch(/\/\/api/);
    expect(svc.logoTransparentUrl).not.toMatch(/\/\/api/);
    expect(svc.splashUrl).not.toMatch(/\/\/api/);
  });

  // ── Meta tag injection ───────────────────────────────────────────────────────

  it('injectMetaTag() should add a <meta name="n2q-image-base"> element', () => {
    // Remove any pre-existing tag from other tests.
    document.querySelector('meta[name="n2q-image-base"]')?.remove();

    const svc = setup();
    svc.injectMetaTag();

    const meta = document.querySelector('meta[name="n2q-image-base"]');
    expect(meta).toBeTruthy();
  });

  it('injectMetaTag() should set content to environment.imageBaseUrl', () => {
    document.querySelector('meta[name="n2q-image-base"]')?.remove();

    const svc = setup();
    svc.injectMetaTag();

    const meta = document.querySelector('meta[name="n2q-image-base"]') as HTMLMetaElement;
    // In the test environment the environment.ts (dev) is used, so imageBaseUrl is ''.
    expect(meta.content).toBe('');
  });

  it('injectMetaTag() called twice should update the existing tag, not add a duplicate', () => {
    document.querySelector('meta[name="n2q-image-base"]')?.remove();

    const svc = setup();
    svc.injectMetaTag();
    svc.injectMetaTag(); // second call

    const tags = document.querySelectorAll('meta[name="n2q-image-base"]');
    expect(tags.length).toBe(1);
  });
});


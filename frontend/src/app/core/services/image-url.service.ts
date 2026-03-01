import { Injectable } from '@angular/core';
import { environment } from '../../../environments/environment';

/** Stable paths for backend-hosted static images.
 *  Must match the RequestPath configured in Program.cs (/resources/images).
 *  Filenames are case-exact (Linux file system is case-sensitive).
 */
const IMAGE_PATH = {
  logo:            '/resources/images/Noise2Quite-logo.png',
  logoTransparent: '/resources/images/Noise2Quite-logo.transparent.png',
  splash:          '/resources/images/Noise2Quite_splash-screen-webApp-V1.png',
} as const;

/**
 * Single source of truth for backend-hosted image URLs.
 *
 * In development the image base is `environment.imageBaseUrl` (localhost:5000).
 * In production it is the production API origin.
 *
 * Usage:
 *   inject(ImageUrlService).logoUrl   → full URL to the logo PNG
 *   inject(ImageUrlService).splashUrl → full URL to the splash PNG
 */
@Injectable({ providedIn: 'root' })
export class ImageUrlService {
  private readonly _base = environment.imageBaseUrl;

  /** Full URL to the app logo PNG. */
  readonly logoUrl            = `${this._base}${IMAGE_PATH.logo}`;

  /** Full URL to the transparent app logo PNG (used in topbar). */
  readonly logoTransparentUrl = `${this._base}${IMAGE_PATH.logoTransparent}`;

  /** Full URL to the splash screen PNG. */
  readonly splashUrl          = `${this._base}${IMAGE_PATH.splash}`;

  /**
   * Injects a <meta name="n2q-image-base"> tag into <head> so the pre-Angular
   * splash screen script in index.html can resolve the correct backend origin.
   * Must be called once, early in app bootstrap (APP_INITIALIZER or AppComponent).
   */
  injectMetaTag(): void {
    if (typeof document === 'undefined') return; // SSR guard
    const existing = document.querySelector('meta[name="n2q-image-base"]');
    if (existing) {
      existing.setAttribute('content', this._base);
      return;
    }
    const meta = document.createElement('meta');
    meta.name    = 'n2q-image-base';
    meta.content = this._base;
    document.head.appendChild(meta);
  }
}


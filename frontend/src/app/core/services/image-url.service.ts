import { Injectable } from '@angular/core';
import { environment } from '../../../environments/environment';

/**
 * Stable paths for backend-hosted static images.
 *
 * Route convention: /api/resources/images/<filename>
 *
 * This path is under /api/* which:
 *   • Azure Static Web Apps forwards to the backend API (production).
 *   • Angular dev-server proxy (proxy.conf.json /api → :5000) forwards in dev.
 *
 * Filenames are case-exact — the Linux container file system is case-sensitive.
 */
const IMAGE_PATH = {
  logo:            '/api/resources/images/Noise2Quite-logo.png',
  logoTransparent: '/api/resources/images/Noise2Quite-logo.transparent.png',
  splash:          '/api/resources/images/Noise2Quite_splash-screen-webApp-V1.png',
} as const;

/**
 * Single source of truth for backend-hosted image URLs.
 *
 * In development `environment.imageBaseUrl` is an empty string so URLs become
 * relative paths (e.g. `/api/resources/images/…`), resolved by the Angular dev
 * proxy which forwards `/api/*` to `localhost:5000`.
 *
 * In production `environment.imageBaseUrl` is the full API origin
 * (e.g. `https://noise2quite-api.azurewebsites.net`) because the Angular SPA
 * is hosted on a different origin (Azure Static Web Apps).
 *
 * Usage:
 *   inject(ImageUrlService).logoUrl            → full URL to the logo PNG
 *   inject(ImageUrlService).logoTransparentUrl → full URL to the transparent PNG
 *   inject(ImageUrlService).splashUrl          → full URL to the splash PNG
 *   inject(ImageUrlService).buildUrl(path)     → arbitrary /api/resources/images/* URL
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
   * Builds a full URL for any file served under /api/resources/images/.
   * @param filename – bare filename, e.g. "Noise2Quite-logo.png"
   */
  buildUrl(filename: string): string {
    return `${this._base}/api/resources/images/${filename}`;
  }

  /**
   * Injects a <meta name="n2q-image-base"> tag into <head> so the pre-Angular
   * splash screen script in index.html can resolve the correct backend origin.
   * Must be called once, early in app bootstrap (AppComponent.ngOnInit).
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


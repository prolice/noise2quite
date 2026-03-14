import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withHashLocation } from '@angular/router';
import {
  provideHttpClient,
  withFetch,
  withInterceptors,
} from '@angular/common/http';

import { routes } from './app.routes';
import { authInterceptor } from './core/auth/auth.interceptor';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withHashLocation()),

    // ── HTTP ──────────────────────────────────────────────────────────────────
    // authInterceptor attaches Bearer tokens to protected API calls
    provideHttpClient(withFetch(), withInterceptors([authInterceptor])),
  ],
};

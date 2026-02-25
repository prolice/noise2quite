import {
  BrowserCacheLocation,
  IPublicClientApplication,
  InteractionType,
  LogLevel,
  PublicClientApplication,
} from '@azure/msal-browser';
import {
  MsalGuardConfiguration,
  MsalInterceptorConfiguration,
} from '@azure/msal-angular';
import { environment } from '../../../environments/environment';

// ─── MSAL instance ─────────────────────────────────────────────────────────────

/**
 * Factory that creates the MSAL PublicClientApplication.
 * Called once by the Angular DI system via provideAuth().
 */
export function msalInstanceFactory(): IPublicClientApplication {
  return new PublicClientApplication({
    auth: {
      clientId:    environment.auth.clientId,
      authority:   environment.auth.authority,
      redirectUri: environment.auth.redirectUri,
      // postLogoutRedirectUri sends the user back to the root after sign-out
      postLogoutRedirectUri: environment.auth.redirectUri,
      // Entra External ID requires the OIDC navigation client
      navigateToLoginRequestUrl: true,
    },
    cache: {
      cacheLocation:        BrowserCacheLocation.SessionStorage,
      storeAuthStateInCookie: false,   // true only needed for IE 11
    },
    system: {
      loggerOptions: {
        logLevel:             environment.production ? LogLevel.Warning : LogLevel.Info,
        piiLoggingEnabled:    false,
        loggerCallback: (level, message) => {
          if (!environment.production) console.log(`[MSAL] ${message}`);
        },
      },
    },
  });
}

// ─── Guard configuration ───────────────────────────────────────────────────────

/**
 * Used by MsalGuard to decide how to trigger login.
 * Redirect is recommended for SPA + Entra External ID.
 */
export function msalGuardConfigFactory(): MsalGuardConfiguration {
  return {
    interactionType: InteractionType.Redirect,
    authRequest: {
      scopes: ['openid', 'profile', 'email', environment.auth.apiScope],
    },
    loginFailedRoute: '/map',   // fall back to public map if auth fails
  };
}

// ─── Interceptor configuration ─────────────────────────────────────────────────

/**
 * Tells MsalInterceptor which URLs need a Bearer token and which scopes to request.
 * Only URLs that match a key in protectedResourceMap will receive the token.
 * The map key is a URL pattern (string prefix or exact match).
 */
export function msalInterceptorConfigFactory(): MsalInterceptorConfiguration {
  const protectedResourceMap = new Map<string, string[] | null>([
    // Attach our API scope to all calls to the backend
    [`${environment.apiBaseUrl}/api/user`, [environment.auth.apiScope]],
    // Microsoft Graph (if needed later)
    // ['https://graph.microsoft.com/v1.0/me', ['user.read']],
  ]);

  return {
    interactionType:      InteractionType.Redirect,
    protectedResourceMap,
  };
}


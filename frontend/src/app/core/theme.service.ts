import { HttpClient } from '@angular/common/http';
import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { environment } from '../../environments/environment';
import { AuthService } from './auth/auth.service';
import { UserProfile } from './auth/auth.models';
import { Language, chooseLanguage, hasChosen, language, readLanguage } from './i18n/i18n';

export type Theme = 'light' | 'dark';
const KEY = 'n2q.theme';

/** The profile held free text before it was a list. */
export const readTheme = (value: string | null | undefined): Theme | null => {
  const text = value?.trim().toLowerCase();
  return text === 'light' || text === 'dark' ? text : null;
};

/** Light or dark, as the user chose; light until then. Kept in the browser, and in the profile once signed in. */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly theme = signal<Theme>(stored() ?? 'light');

  constructor() {
    // For what Leaflet draws outside of the components (styles.scss).
    effect(() => { document.documentElement.dataset['theme'] = this.theme(); });
  }

  choose(theme: Theme): void {
    this.theme.set(theme);
    try { localStorage.setItem(KEY, theme); } catch { /* storage refused: for this visit only */ }
  }
  toggle(): void { this.choose(this.theme() === 'dark' ? 'light' : 'dark'); }
}

function stored(): Theme | null {
  try { return readTheme(localStorage.getItem(KEY)); } catch { return null; }
}

/** The theme and the language follow the account from one device to another. */
@Injectable({ providedIn: 'root' })
export class ProfileThemeService {
  private readonly http  = inject(HttpClient);
  private readonly auth  = inject(AuthService);
  private readonly theme = inject(ThemeService);
  private readonly router = inject(Router);
  private readonly url   = `${environment.apiBaseUrl}/api/user/profile`;
  /** What the profile says; undefined while it is not known, so that nothing is overwritten. */
  private saved: Theme | null | undefined;
  /** The language of the profile, to take on this new device. */
  private readonly spoken = signal<Language | null>(null);

  constructor() {
    effect(() => {
      const signedIn = this.auth.isLoggedIn();
      this.saved = undefined;
      if (signedIn) untracked(() => this.load());
    });
    effect(() => { const theme = this.theme.theme(); untracked(() => this.save(theme)); });
    // It loads the page again. The address changes only at the end of a navigation: before, that would open the sign-in page again.
    effect(() => {
      const spoken = this.spoken();
      if (spoken && !this.router.currentNavigation()) untracked(() => chooseLanguage(spoken));
    });
  }

  private load(): void {
    this.http.get<UserProfile>(this.url).subscribe({
      next: profile => {
        this.saved = readTheme(profile.theme);
        if (this.saved) this.theme.choose(this.saved);
        // On a new device. A choice made in this browser stays.
        const spoken = readLanguage(profile.preferredLanguage);
        if (spoken && !hasChosen()) this.spoken.set(spoken);
        // Chosen here with the flags since: the profile follows, for the next new device.
        else if (hasChosen() && spoken !== language()) this.http.put(this.url, { preferredLanguage: language() }).subscribe({ error: () => { /* next visit */ } });
      },
      error: () => { /* the choice of this browser stays */ },
    });
  }

  private save(theme: Theme): void {
    if (this.saved === undefined || this.saved === theme) return;
    this.saved = theme;
    this.http.put(this.url, { theme }).subscribe({ error: () => { /* kept in this browser */ } });
  }
}

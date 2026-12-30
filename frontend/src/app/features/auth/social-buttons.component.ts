import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { AuthService, SocialProvider } from '../../core/auth/auth.service';
import { TextPipe } from '../../core/i18n/i18n';

/** Only the services that the server can use; nothing at all when there is none. */
@Component({
  selector: 'app-social-buttons',
  standalone: true,
  imports: [TextPipe],
  template: `
    @if (providers().length) {
      <div class="divider"><span>{{ 'or' | t }}</span></div>
      @for (p of providers(); track p) {
        <button type="button" (click)="auth.loginWithProvider(p)">
          <!-- The logos as their owners give them: neither their colours nor their shape may change. -->
          @switch (p) {
            @case ('google') {
              <svg viewBox="0 0 48 48" aria-hidden="true">
                <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
                <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
                <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
                <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
              </svg>
              {{ 'Continue with {0}' | t: 'Google' }}
            }
            @case ('facebook') {
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#0866FF" d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/>
              </svg>
              {{ 'Continue with {0}' | t: 'Facebook' }}
            }
            @case ('twitter') {
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#000" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>
              </svg>
              {{ 'Continue with {0}' | t: 'X' }}
            }
          }
        </button>
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: block; }
    .divider { display: flex; align-items: center; margin: 1.25rem 0; font-size: .72rem; color: #5b6b82; }
    .divider::before, .divider::after { content: ''; flex: 1; border-top: 1px solid #e5e7eb; }
    .divider span { padding: 0 .75rem; }
    button { display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%; min-height: 40px; margin-top: .5rem;
             padding: 0 12px; border: 1px solid #747775; border-radius: 8px; background: #fff; color: #1f1f1f;
             font: 500 14px/20px inherit; font-family: inherit; cursor: pointer; }
    button:hover { background: #f8fafd; }
    button:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
    svg { width: 18px; height: 18px; flex: none; }
  `],
})
export class SocialButtonsComponent {
  readonly auth = inject(AuthService);
  readonly providers = signal<SocialProvider[]>([]);

  constructor() { void this.auth.socialProviders().then(p => this.providers.set(p)); }
}

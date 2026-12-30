import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { LANGUAGES, TextPipe, chooseLanguage, language } from '../../core/i18n/i18n';
import { FlagComponent } from '../../shared/components/flag.component';
import { OWNER, PrivacyText } from './privacy-text';

/** What the site keeps about people. Public; Google and Facebook ask for its address too. */
@Component({
  selector: 'app-privacy',
  standalone: true,
  imports: [RouterLink, TextPipe, FlagComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header>
      <a routerLink="/"><span aria-hidden="true">←</span> {{ text.home }}</a>
      <div role="group" [attr.aria-label]="'Language' | t">
        @for (l of languages; track l.id) {
          <button type="button" [attr.lang]="l.id" [attr.aria-pressed]="l.id === language" [attr.aria-label]="l.name" [title]="l.name" (click)="chooseLanguage(l.id)"><app-flag [language]="l.id"/></button>
        }
      </div>
    </header>
    <main>
      <h1>{{ text.title }}</h1>
      <p class="lead">{{ text.lead }}</p>
      <p class="owner">{{ text.ownerIs }} <b>{{ owner.name }}</b>, <a [href]="'mailto:' + owner.mail">{{ owner.mail }}</a></p>
      @for (part of text.parts; track part[0]) {
        <section>
          <h2>{{ part[0] }}</h2>
          @for (p of part[1]; track p) { <p>{{ p }}</p> }
        </section>
      }
      <p><a class="go" routerLink="/account" fragment="delete">{{ auth.isLoggedIn() ? text.account : text.signIn }}</a></p>
      <p class="date">{{ text.updated }}</p>
    </main>
  `,
  styles: [`
    :host { --bg: #f6f8fc; --ink: #0f1b30; --soft: #51607a; --line: #cbd5e1; --accent: #1d4ed8; --on: #fff;
            display: block; height: 100%; overflow: hidden auto; background: var(--bg); color: var(--ink); line-height: 1.6; }
    :host-context([data-theme='dark']) { --bg: #0b1424; --ink: #e8eefb; --soft: #a3b3cc; --line: #3a4a68; --accent: #7fb0ff; --on: #0b1424; }
    header { position: sticky; top: 0; display: flex; align-items: center; justify-content: space-between; min-height: 58px; padding: 0 1.2rem; background: #14285f; }
    header a { padding: .5rem 0; color: #fff; font-weight: 600; }
    header div { display: flex; gap: .2rem; }
    header button { display: grid; place-items: center; min-width: 34px; height: 34px; border: 0; border-radius: 8px; background: none; cursor: pointer; opacity: .55; }
    header button:hover, header button[aria-pressed='true'] { opacity: 1; }
    header button[aria-pressed='true'] { background: rgba(255, 255, 255, .2); }
    main { max-width: 720px; margin: 0 auto; padding: 2.4rem 1.4rem 4rem; }
    h1 { font-size: clamp(1.7rem, 4vw, 2.4rem); line-height: 1.15; }
    h2 { margin-top: 2rem; font-size: 1.2rem; }
    p { margin-top: .6rem; }
    a { color: var(--accent); }
    .lead { color: var(--soft); font-size: 1.1rem; }
    .owner { margin-top: 1.2rem; padding: .8rem 1rem; border: 1px solid var(--line); border-radius: 10px; }
    .go { display: inline-block; margin-top: 1rem; padding: .55rem 1.1rem; border-radius: 19px; background: var(--accent); color: var(--on); font-weight: 600; text-decoration: none; }
    .date { margin-top: 1.6rem; color: var(--soft); font-size: .88rem; }
    :focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 4px; }
    header :focus-visible { outline-color: #fff; }
  `],
})
export class PrivacyComponent {
  readonly auth  = inject(AuthService);
  readonly text  = inject(ActivatedRoute).snapshot.data['privacy'] as PrivacyText;
  readonly owner = OWNER;
  readonly languages = LANGUAGES;
  readonly language  = language();
  readonly chooseLanguage = chooseLanguage;

  constructor() { document.title = `${this.text.title} – Noise2Quite`; }
}

import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LANGUAGES, TextPipe, chooseLanguage, language } from '../../core/i18n/i18n';
import { FlagComponent } from './flag.component';

/** Top of a page outside the map: back to it, and the language. */
@Component({
  selector: 'app-page-header',
  standalone: true,
  imports: [RouterLink, TextPipe, FlagComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header>
      <a routerLink="/map"><span aria-hidden="true">←</span> {{ 'Back to map' | t }}</a>
      <div role="group" [attr.aria-label]="'Language' | t">
        @for (l of languages; track l.id) {
          <button type="button" [attr.lang]="l.id" [attr.aria-pressed]="l.id === language" [attr.aria-label]="l.name" [title]="l.name" (click)="chooseLanguage(l.id)"><app-flag [language]="l.id"/></button>
        }
      </div>
    </header>`,
  styles: `
    :host { position: sticky; top: 0; z-index: 5; display: block; }
    header { display: flex; align-items: center; justify-content: space-between; min-height: 58px; padding: 0 1.2rem; background: #14285f; }
    a { padding: .5rem 0; color: #fff; font-weight: 600; }
    div { display: flex; gap: .2rem; }
    button { display: grid; place-items: center; min-width: 34px; height: 34px; border: 0; border-radius: 8px; background: none; cursor: pointer; opacity: .55; }
    button:hover, button[aria-pressed='true'] { opacity: 1; }
    button[aria-pressed='true'] { background: rgba(255, 255, 255, .2); }
    :focus-visible { outline: 2px solid #fff; outline-offset: 3px; border-radius: 4px; }`,
})
export class PageHeaderComponent {
  readonly languages = LANGUAGES;
  readonly language  = language();
  readonly chooseLanguage = chooseLanguage;
}

import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { Language } from '../../core/i18n/i18n';

/** Drawn here: Windows has no flag among its emoji. Always beside the name of the language, so not read out. */
@Component({
  selector: 'app-flag',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg viewBox="0 0 24 16" aria-hidden="true" focusable="false">
      @switch (language) {
        @case ('fr') { <path fill="#fff" d="M0 0h24v16H0z"/><path fill="#002395" d="M0 0h8v16H0z"/><path fill="#ed2939" d="M16 0h8v16h-8z"/> }
        @case ('nl') { <path fill="#fff" d="M0 0h24v16H0z"/><path fill="#ae1c28" d="M0 0h24v5.33H0z"/><path fill="#21468b" d="M0 10.67h24V16H0z"/> }
        @case ('de') { <path fill="#dd0000" d="M0 0h24v16H0z"/><path fill="#111" d="M0 0h24v5.33H0z"/><path fill="#ffce00" d="M0 10.67h24V16H0z"/> }
        @case ('en') {
          <path fill="#012169" d="M0 0h24v16H0z"/><path stroke="#fff" stroke-width="3.2" d="m0 0 24 16M24 0 0 16"/><path stroke="#c8102e" stroke-width="1.3" d="m0 0 24 16M24 0 0 16"/>
          <path stroke="#fff" stroke-width="5.4" d="M12 0v16M0 8h24"/><path stroke="#c8102e" stroke-width="3.2" d="M12 0v16M0 8h24"/> }
      }
    </svg>`,
  styles: `
    :host { display: inline-flex; flex: none; vertical-align: middle; }
    svg { display: block; width: 21px; height: 14px; border-radius: 2.5px; box-shadow: 0 0 0 1px rgba(148, 163, 184, .55); }`,
})
export class FlagComponent { @Input({ required: true }) language!: Language; }

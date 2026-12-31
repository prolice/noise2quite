import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ThemeService } from '../../../core/theme.service';
import { TextPipe, tr } from '../../../core/i18n/i18n';

const PAGES = [['/admin', tr('Users')], ['/admin/access-levels', tr('Roles')], ['/admin/airports', tr('Airports')], ['/admin/nights', tr('Night runs')], ['/admin/stations', tr('Stations')], ['/admin/measures', tr('Measures')], ['/admin/analysis', tr('Noise analysis')],
  ['/admin/charts', tr('Route charts')], ['/admin/route-check', tr('Route check')], ['/admin/forecast', tr('Forecast')], ['/admin/which-aircraft', tr('Which aircraft')]];

/** Frame of a page of the administration: its bar, then what is given inside. */
@Component({
  selector: 'app-admin-page',
  standalone: true,
  imports: [RouterLink, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="admin-page">
      <nav class="admin-topbar" [attr.aria-label]="'Admin navigation' | t">
        <a class="admin-topbar__brand" routerLink="/map" [title]="'Noise2Quite — back to map' | t">🎧 Noise2Quite</a>
        <span class="admin-topbar__sep"></span><span class="admin-topbar__section">{{ 'Admin' | t }}</span>
        <div class="admin-topbar__nav">
          @for (p of pages; track p[0]) { <a class="admin-topbar__nav-link" [class.admin-topbar__nav-link--active]="p[0] === active()" [attr.aria-current]="p[0] === active() ? 'page' : null" [routerLink]="p[0]">{{ p[1] }}</a> }
        </div>
        <span class="admin-topbar__spacer"></span>
        <button type="button" class="admin-topbar__back look" (click)="theme.toggle()" [attr.aria-label]="theme.theme() === 'dark' ? ('Light theme' | t) : ('Dark theme' | t)">{{ theme.theme() === 'dark' ? '☀' : '☾' }}</button>
        <a class="admin-topbar__back" routerLink="/map">← {{ 'Map' | t }}</a>
      </nav>
      <main class="admin-content"><ng-content/></main>
    </div>`,
  styleUrl: '../_admin-shared.scss',
  styles: `.look { background: none; cursor: pointer; } .admin-content { max-width: 1440px; } :host-context([data-theme='dark']) .admin-page { background: #0b1424; }`,
})
export class AdminPageComponent {
  readonly active = input.required<string>();
  readonly theme  = inject(ThemeService);
  readonly pages  = PAGES;
}

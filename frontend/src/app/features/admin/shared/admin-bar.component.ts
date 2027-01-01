import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injectable, Input, OnChanges, afterNextRender, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { airportCode, chooseAirport } from '../../../core/airport/airport-choice';
import { TextPipe, tr } from '../../../core/i18n/i18n';
import { AirportState } from '../../../core/models/airport-admin.models';
import { AdminService } from '../../../core/services/admin.service';
import { AirportService } from '../../../core/services/airport.service';
import { ThemeService } from '../../../core/theme.service';

const PAGES = [['/admin', tr('Users')], ['/admin/access-levels', tr('Roles')], ['/admin/airports', tr('Airports')], ['/admin/nights', tr('Night runs')], ['/admin/stations', tr('Stations')], ['/admin/measures', tr('Measures')], ['/admin/analysis', tr('Noise analysis')],
  ['/admin/charts', tr('Route charts')], ['/admin/route-check', tr('Route check')], ['/admin/forecast', tr('Forecast')], ['/admin/which-aircraft', tr('Which aircraft')]];

/** Every airport of the site, those being prepared too. Read once: the bar is made again on each page. */
@Injectable({ providedIn: 'root' })
export class AdminAirportList {
  private readonly admin = inject(AdminService);
  private readonly states = signal<AirportState[]>([]);
  readonly all = computed(() => this.states().map(a => ({ icao: a.sheet.icao, city: a.sheet.city || a.sheet.name, open: a.sheet.open })));
  private asked = false;
  load(): void {
    if (this.asked) return;
    this.asked = true;
    this.admin.getAirportStates().subscribe({
      next: all => this.states.set(all),
      error: () => { this.asked = false; },   // the bar still says which airport it is
    });
  }
  /** An airport was added, changed or deleted: asked again by the next page. */
  forget(): void { this.asked = false; }
}

/** Bar of every page of the administration. It always says which airport the page is about: what is changed or deleted there belongs to it. */
@Component({
  selector: 'app-admin-bar',
  standalone: true,
  imports: [RouterLink, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="admin-topbar" role="navigation" [attr.aria-label]="'Admin navigation' | t">
      <a class="admin-topbar__brand" routerLink="/map" [title]="'Noise2Quite — back to map' | t">🎧 Noise2Quite</a>
      <span class="admin-topbar__sep"></span><span class="admin-topbar__section">{{ 'Admin' | t }}</span>
      @if (scope === 'site') {
        <span class="place place--site" [title]="'This page is the same for all airports' | t">{{ 'All airports' | t }}</span>
      } @else if (scope === 'page') {
        <label class="place" [title]="'Airport of this page: what you see and change here belongs to it' | t"><i aria-hidden="true">✈</i>
          <select [attr.aria-label]="'Airport of this page: what you see and change here belongs to it' | t" (change)="go($any($event.target).value)">
            @for (a of choice(); track a.icao) { <option [value]="a.icao" [selected]="a.icao === current">{{ a.icao }}{{ a.city ? ' · ' + a.city : '' }}{{ a.open ? '' : ' (' + ('In preparation' | t) + ')' }}</option> }
          </select></label>
      } @else {
        <span class="place" [title]="'Airport being changed' | t"><i aria-hidden="true">✈</i> {{ scope }}</span>
      }
      <div class="admin-topbar__nav">
        @for (p of pages; track p[0]) { <a class="admin-topbar__nav-link" [class.admin-topbar__nav-link--active]="p[0] === active" [attr.aria-current]="p[0] === active ? 'page' : null" [routerLink]="p[0]">{{ p[1] }}</a> }
      </div>
      <span class="admin-topbar__spacer"></span>
      @if (themed) { <button type="button" class="admin-topbar__back look" (click)="theme.toggle()" [attr.aria-label]="theme.theme() === 'dark' ? ('Light theme' | t) : ('Dark theme' | t)">{{ theme.theme() === 'dark' ? '☀' : '☾' }}</button> }
      <a class="admin-topbar__back" routerLink="/map">← {{ 'Map' | t }}</a>
    </nav>`,
  styleUrl: '../_admin-shared.scss',
  // No box of its own: the bar stays at the top of the whole page, not of this element.
  styles: `
    :host { display: contents; }
    .look { background: none; cursor: pointer; }
    .place { display: inline-flex; align-items: center; gap: .3rem; flex-shrink: 0; max-width: 17rem; padding: .2rem .6rem; border-radius: 999px; background: #fde68a; color: #1e293b; font-size: .82rem; font-weight: 700; }
    .place i { font-style: normal; }
    .place select { min-width: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; text-overflow: ellipsis; }
    .place option { background: #fff; color: #1e293b; font-weight: 400; }
    .place:focus-within { outline: 2px solid #fff; outline-offset: 2px; }
    .place select:focus { outline: none; }
    .place--site { background: none; border: 1px solid rgba(255,255,255,.4); color: #fff; font-weight: 500; }
    @media (max-width: 560px) { .place { max-width: 6.4rem; padding: .2rem .4rem; } .place i { display: none; } .place--site { overflow: hidden; white-space: nowrap; font-size: .7rem; } }`,
})
export class AdminBarComponent implements OnChanges {
  // Not signals: the unit tests, which run without the compiler of Angular, would not see them.
  @Input({ required: true }) active!: string;
  /** What the page is about: its airport, the whole site, or the code of the airport being changed. */
  @Input() scope = 'page';
  /** The pages of the accounts have no dark theme. */
  @Input() themed = true;

  readonly theme   = inject(ThemeService);
  readonly pages   = PAGES;
  readonly current = airportCode();
  private readonly airport = inject(AirportService);
  private readonly list    = inject(AdminAirportList);
  readonly choice = computed(() => {
    const all = this.list.all();
    if (all.some(a => a.icao === this.current)) return all;
    const here = this.airport.active();
    return [{ icao: this.current, city: here.icao === this.current ? here.city : '', open: true }, ...all];
  });

  constructor() {
    const before = document.title;
    inject(DestroyRef).onDestroy(() => { document.title = before; });
    const host = inject<ElementRef<HTMLElement>>(ElementRef);
    // The menu scrolls sideways when it lacks room: the page shown must be seen in it.
    afterNextRender(() => host.nativeElement.querySelector('.admin-topbar__nav-link--active')?.scrollIntoView?.({ inline: 'center', block: 'nearest' }));
  }

  ngOnChanges(): void {
    // The tab of the browser says it too: two airports are easily open side by side.
    document.title = `${this.scope === 'site' ? '' : `${this.scope === 'page' ? this.current : this.scope} · `}${tr('Admin')} · Noise2Quite`;
    if (this.scope === 'page') this.list.load();
  }

  /** The same page for another airport. It loads again, so that nothing of the first one stays. */
  go(icao: string): void { chooseAirport(icao, this.active); }
}

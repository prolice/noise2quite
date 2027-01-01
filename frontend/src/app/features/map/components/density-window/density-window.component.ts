import { ChangeDetectionStrategy, Component, DestroyRef, Injectable, computed, effect, inject, input, output, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import * as L from 'leaflet';
import { TextPipe, figure, locale, tenth, tr } from '../../../../core/i18n/i18n';
import { ApiService } from '../../../../core/services/api.service';
import { BasemapService } from '../../../../core/services/basemap.service';
import { DENSITY_RAMPS, DensityGrid, DensityLayer, densityAt, densityPlace, densityTicks, readDensity } from '../../services/density-layer';
import { FlightDensity } from '../../../../core/models/density.models';
import { from, map, switchMap } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class DensityWindow { readonly open = signal(false); }

/** Where aircraft fly low, over several days: the picture under the map, its scale, and the number under the mouse. */
@Component({
  selector: 'app-density-window',
  standalone: true,
  imports: [TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-labelledby="dw-title">
      <header class="mw__head"><h2 id="dw-title">🔥 {{ 'Flight density' | t }}</h2>
        <button type="button" (click)="folded.set(!folded())" [attr.aria-expanded]="!folded()" [attr.aria-label]="(folded() ? 'Unfold' : 'Fold') | t" [title]="(folded() ? 'Unfold' : 'Fold') | t">{{ folded() ? '▢' : '–' }}</button>
        <button type="button" (click)="window.open.set(false)" [attr.aria-label]="'Close this window' | t" [title]="'Close' | t">✕</button></header>
      <div class="mw__body">
        <div class="dw__row">
          <div class="dw__choice" role="group" [attr.aria-label]="'Hours counted' | t">
            <button type="button" [attr.aria-pressed]="!night()" (click)="night.set(false)">{{ '24 hours' | t }}</button>
            <button type="button" [attr.aria-pressed]="night()" (click)="night.set(true)" [title]="'From 23:00 to 07:00' | t">🌙 {{ 'Night' | t }}</button>
          </div>
          <div class="dw__choice" role="group" [attr.aria-label]="'Period' | t">
            @for (d of periods; track d) { <button type="button" [attr.aria-pressed]="days() === d" (click)="days.set(d)">{{ d === 1 ? ('1 day' | t) : ('{0} days' | t:d) }}</button> }
          </div>
        </div>
        @if (found.error()) { <p role="status">{{ 'The density is not ready for this airport yet.' | t }}</p> }
        @else if (shown(); as s) {
          <div class="dw__scale" aria-hidden="true"><i [style.background]="gradient()"></i>
            <span>{{ 'Few' | t }}</span>@for (k of ticks(); track k.n) { <b [style.left.%]="k.at">{{ k.n }}</b> }<span>{{ 'Many' | t }}</span></div>
          <p class="dw__unit">{{ 'Flights a day within {0} m, under {1} ft' | t:s.data.withinM:number(s.data.belowFt) }}</p>
          <p class="dw__here" aria-live="off">@if (here(); as h) { <strong>{{ amount(h.day) }}</strong> {{ 'flights a day here, {0} of them at night' | t:amount(h.night) }} } @else { {{ 'Point at a place on the map to read its number.' | t }} }</p>
          @if (canSearch()) { <button type="button" class="dw__home" (click)="search.emit()">🏠 {{ 'And over my home?' | t }}</button> }
          <label class="dw__dark"><input type="checkbox" [checked]="dark()" (change)="dark.set(!dark())"> {{ 'Dark map under the density' | t }}</label>
          <p class="dw__note">{{ period() }} {{ 'Beyond {0} km from the airport some flights are not recorded: the picture fades.' | t:s.data.knownKm }}</p>
        } @else { <p role="status">{{ 'Loading…' | t }}</p> }
      </div>
    </section>`,
  styleUrls: ['../../services/map-window.scss', './density-window.component.scss'],
  host: { '[class.is-folded]': 'folded()' },
})
export class DensityWindowComponent {
  readonly window    = inject(DensityWindow);
  readonly map       = input<L.Map | null>(null);
  readonly canSearch = input(false);
  readonly search    = output<void>();
  private readonly api     = inject(ApiService);
  private readonly basemap = inject(BasemapService);

  readonly periods = [1, 7, 30] as const;
  readonly days    = signal<number>(30);
  readonly night   = signal(false);
  readonly dark    = signal(true);
  /** On a phone, the picture first. */
  readonly folded  = signal(innerWidth <= 640);
  readonly here    = signal<{ day: number; night: number } | null>(null);

  readonly found = rxResource({ params: () => this.days(), stream: ({ params }) => this.api.getFlightDensity(params).pipe(switchMap(data => from(readDensity(data)).pipe(map(grid => ({ data, grid }))))) });
  /** The picture before stays until the next one is ready. */
  readonly shown = signal<{ data: FlightDensity; grid: DensityGrid } | null>(null);
  private readonly look = computed(() => this.basemap.shownLook().startsWith('dark') ? 'dark' as const : 'light' as const);

  readonly ticks    = computed(() => { const s = this.shown(); return s ? densityTicks(s.grid.most).map(n => ({ n, at: densityPlace(n, s.grid.most) * 100 })) : []; });
  readonly gradient = computed(() => `linear-gradient(90deg, ${DENSITY_RAMPS[this.look()].map(([at, r, g, b, o]) => `rgba(${r}, ${g}, ${b}, ${o}) ${at * 100}%`).join(', ')}), ${this.look() === 'dark' ? '#1a1a1a' : '#f1f5f9'}`);
  readonly period   = computed(() => {
    const s = this.shown();
    if (!s) return '';
    const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'long', timeZone: 'UTC' });
    return s.data.days === 1 ? tr('Counted on {0}.', day(s.data.to)) : tr('Average of {0} days, from {1} to {2}.', s.data.days, day(s.data.from), day(s.data.to));
  });

  readonly number = (n: number) => n.toLocaleString(locale());
  /** Less than ten: with a tenth, a flight every other day is not nothing. */
  amount(n: number): string { return n > 0 && n < 10 ? tenth(n) : figure(Math.round(n)); }

  private layer?: DensityLayer;
  private on: L.Map | null = null;
  private readonly point = (e: L.LeafletMouseEvent) => { const s = this.shown(); this.here.set(s && densityAt(s.data, s.grid, e.latlng)); };

  constructor() {
    effect(() => { if (this.found.hasValue()) this.shown.set(this.found.value()!); else if (this.found.error()) this.shown.set(null); });
    effect(() => {
      const on = this.map();
      if (on !== this.on) { this.leave(); this.on = on; if (on) { this.layer = new DensityLayer(on); on.on('mousemove', this.point).on('click', this.point); } }
      const s = this.shown();
      if (s) this.layer?.show(s.data, s.grid, this.night(), this.look()); else this.layer?.remove();
    });
    effect(() => this.basemap.lend(this.dark() && this.map() ? 'dark' : null));
    inject(DestroyRef).onDestroy(() => { this.leave(); this.basemap.lend(null); });
  }

  private leave(): void { this.layer?.remove(); this.layer = undefined; this.on?.off('mousemove', this.point).off('click', this.point); }
}

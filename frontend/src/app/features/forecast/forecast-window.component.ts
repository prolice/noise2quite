import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal } from '@angular/core';
import * as L from 'leaflet';
import { TextPipe } from '../../core/i18n/i18n';
import { ForecastMapLayer } from './forecast-map-layer';
import { ForecastStore } from './forecast-store';
import { ForecastComponent } from './forecast.component';

/** The forecast over the map, which shows the same hour at every station. */
@Component({
  selector: 'app-forecast-window',
  standalone: true,
  imports: [ForecastComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-labelledby="fcw-title">
      <header class="mw__head"><h2 id="fcw-title">🌦 {{ 'Noise forecast' | t }}</h2>
        <button type="button" (click)="folded.set(!folded())" [attr.aria-expanded]="!folded()" [attr.aria-label]="(folded() ? 'Unfold' : 'Fold') | t" [title]="(folded() ? 'Unfold' : 'Fold') | t">{{ folded() ? '▢' : '–' }}</button>
        <button type="button" (click)="store.open.set(false)" [attr.aria-label]="'Close this window' | t" [title]="'Close' | t">✕</button></header>
      <div class="mw__body"><app-forecast [inWindow]="true"/></div>
    </section>`,
  styleUrl: '../map/services/map-window.scss',
  host: { '[class.is-folded]': 'folded()' },
})
export class ForecastWindowComponent {
  readonly store  = inject(ForecastStore);
  /** Null in 3D: the flat map is hidden. */
  readonly map    = input<L.Map | null>(null);
  readonly folded = signal(false);
  private layer?: ForecastMapLayer;
  private on: L.Map | null = null;

  constructor() {
    effect(() => {
      const map = this.map(), f = this.store.forecast(), day = this.store.day(), index = this.store.index(), station = this.store.station()?.id ?? null;
      if (map !== this.on) { this.layer?.remove(); this.layer = undefined; this.on = map; }
      if (!map || !f || !day) return;
      (this.layer ??= new ForecastMapLayer(map, id => this.store.choose(id))).show(f, day, index, station);
    });
    inject(DestroyRef).onDestroy(() => this.layer?.remove());
  }
}

import { ChangeDetectionStrategy, Component, DestroyRef, Injectable, effect, inject, input, output, signal, viewChild } from '@angular/core';
import * as L from 'leaflet';
import { TextPipe } from '../../core/i18n/i18n';
import { PlaceAircraft } from '../../core/models/history.models';
import { PlaceMapLayer } from './place-map-layer';
import { WhichAircraftComponent } from './which-aircraft.component';

@Injectable({ providedIn: 'root' })
export class WhichAircraftWindow { readonly open = signal(false); }

/** "Which aircraft was that?" over the map, which gives the place and draws the answer. */
@Component({
  selector: 'app-which-aircraft-window',
  standalone: true,
  imports: [WhichAircraftComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-labelledby="waw-title">
      <header class="mw__head"><h2 id="waw-title">🔎 {{ 'Which aircraft was that?' | t }}</h2>
        <button type="button" (click)="folded.set(!folded())" [attr.aria-expanded]="!folded()" [attr.aria-label]="(folded() ? 'Unfold' : 'Fold') | t" [title]="(folded() ? 'Unfold' : 'Fold') | t">{{ folded() ? '▢' : '–' }}</button>
        <button type="button" (click)="window.open.set(false)" [attr.aria-label]="'Close this window' | t" [title]="'Close' | t">✕</button></header>
      <div class="mw__body"><app-which-aircraft #view [inWindow]="true" [canPick]="!!map()" (watch)="watch.emit($event)"/></div>
    </section>`,
  styleUrl: '../map/services/map-window.scss',
  host: { '[class.is-folded]': 'folded()' },
})
export class WhichAircraftWindowComponent {
  readonly window = inject(WhichAircraftWindow);
  /** Null in 3D: the flat map is hidden. */
  readonly map    = input<L.Map | null>(null);
  readonly watch  = output<PlaceAircraft>();
  readonly folded = signal(false);
  private readonly view = viewChild.required<WhichAircraftComponent>('view');
  private layer?: PlaceMapLayer;
  private on: L.Map | null = null;

  constructor() {
    const layer = () => {
      const map = this.map();
      if (map !== this.on) { this.layer?.remove(); this.on = map; this.layer = map ? new PlaceMapLayer(map, p => this.view().choose(p), id => this.view().select(id)) : undefined; }
      return this.layer;
    };
    effect(() => layer()?.pick(this.view().picking()));
    effect(() => { const v = this.view(); layer()?.show(v.place(), v.aircraft(), v.selected(), v.now()); });
    inject(DestroyRef).onDestroy(() => this.layer?.remove());
  }
}

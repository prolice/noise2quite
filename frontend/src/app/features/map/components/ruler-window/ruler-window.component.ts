import { ChangeDetectionStrategy, Component, DestroyRef, Injectable, computed, effect, inject, input, signal, untracked } from '@angular/core';
import * as L from 'leaflet';
import { TextPipe } from '../../../../core/i18n/i18n';
import { directionText, distanceText, nauticalText } from '../../services/distance';
import { Leg, Ruler } from '../../services/ruler';
import { TrackSelectionService } from '../../services/track-selection.service';

@Injectable({ providedIn: 'root' })
export class RulerWindow {
  readonly open = signal(false);
  /** The clicks on the map are points of the measure. */
  readonly measuring = signal(false);
}

/** Distances on the map, from point to point. */
@Component({
  selector: 'app-ruler-window',
  standalone: true,
  imports: [TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-labelledby="rw-title">
      <header class="mw__head"><h2 id="rw-title">📏 {{ 'Measure a distance' | t }}</h2>
        <button type="button" (click)="window.open.set(false)" [attr.aria-label]="'Close this window' | t" [title]="'Close' | t">✕</button></header>
      <div class="mw__body">
        @if (legs().length) {
          <p class="rw__total" aria-live="polite"><strong>{{ distance(total()) }}</strong> <small>{{ nautical(total()) }}</small></p>
          <ol>@for (l of legs(); track $index) { <li><b>{{ distance(l.m) }}</b> <span>{{ direction(l.deg) }}</span></li> }</ol>
        }
        @if (window.measuring()) {
          <p role="status">{{ (points() === 0 ? 'Click on the map to put the first point.' : points() === 1 ? 'Click where the measure ends.' : 'Click to go on, double click to end.') | t }}</p>
        }
        <div class="rw__row">
          @if (window.measuring() && points() > 1) { <button type="button" class="rw__main" (click)="ruler?.end()">{{ 'Finish' | t }}</button> }
          @if (points() > 0) { <button type="button" (click)="ruler?.undo()">{{ 'Remove the last point' | t }}</button> }
          @if (!window.measuring()) { <button type="button" class="rw__main" (click)="again()">{{ 'New measure' | t }}</button> }
        </div>
        <p class="rw__note">{{ 'Along the ground, in a straight line.' | t }}</p>
      </div>
    </section>`,
  styleUrl: '../../services/map-window.scss',
  styles: `
    :host { left: 50%; width: min(300px, calc(100% - 20px)); margin-left: max(-150px, -50% + 10px); color: #1f2937; }
    :host-context([data-theme='dark']) { color: #e2e8f0; }
    .mw__body { display: grid; gap: .55rem; } p { margin: 0; }
    .rw__total strong { font-size: 1.5rem; font-variant-numeric: tabular-nums; } .rw__total small { margin-left: .5rem; opacity: .75; }
    ol { max-height: 9rem; margin: 0; padding-left: 1.4rem; overflow: auto; font-variant-numeric: tabular-nums; } li span { margin-left: .4rem; opacity: .8; }
    .rw__row { display: flex; flex-wrap: wrap; gap: .4rem; }
    .rw__row button { flex: 1 1 auto; min-height: 36px; padding: 0 .7rem; font: inherit; color: inherit; background: none; border: 1px solid color-mix(in srgb, currentColor 30%, transparent); border-radius: 9px; cursor: pointer; }
    .rw__row .rw__main { color: #fff; font-weight: 600; background: #1d4ed8; border-color: #1d4ed8; }
    .rw__row button:focus-visible { outline: 2px solid #3b82f6; outline-offset: 2px; }
    .rw__note { font-size: .76rem; opacity: .8; }
    @media (max-width: 640px) { :host { top: auto; bottom: calc(44px + var(--replay-h, 0px)); } .rw__note { display: none; } }`,
})
export class RulerWindowComponent {
  readonly window = inject(RulerWindow);
  readonly map    = input<L.Map | null>(null);
  private readonly selection = inject(TrackSelectionService);

  readonly legs   = signal<Leg[]>([]);
  readonly points = signal(0);
  readonly total  = computed(() => this.legs().reduce((sum, l) => sum + l.m, 0));
  readonly distance  = distanceText;
  readonly nautical  = nauticalText;
  readonly direction = directionText;
  ruler?: Ruler;

  constructor() {
    effect(() => { const map = this.map(); untracked(() => { this.ruler?.remove(); this.ruler = map ? new Ruler(map, (legs, points, on) => { this.legs.set(legs); this.points.set(points); this.window.measuring.set(on); }) : undefined; if (map) this.again(); }); });
    // Something else asks for the clicks of the map.
    effect(() => { if (!this.window.measuring()) untracked(() => this.ruler?.end()); });
    effect(() => { if (this.selection.drawing()) untracked(() => this.ruler?.end()); });
    inject(DestroyRef).onDestroy(() => { this.ruler?.remove(); this.window.measuring.set(false); });
  }

  again(): void { this.selection.drawing.set(null); this.ruler?.start(); }
}

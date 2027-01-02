import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, resource, signal } from '@angular/core';
import * as L from 'leaflet';
import { airportCode } from '../../../../core/airport/airport-choice';
import { TextPipe } from '../../../../core/i18n/i18n';
import { NoiseZonesLayer, NoiseZonesService, ZoneBand, ZoneSetId, approvedOn, bandAt, bandLevel, bandName, officialNote, publishedOn, setAbout, setName, zoneColour } from '../../services/noise-zones';

/** The official noise zones of the airport: which ones, what each colour means, where they come from, and the zone under the mouse. */
@Component({
  selector: 'app-noise-zones-window',
  standalone: true,
  imports: [TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-labelledby="nz-title">
      <header class="mw__head"><h2 id="nz-title">🏘 {{ 'Noise zones' | t }}</h2>
        <button type="button" (click)="folded.set(!folded())" [attr.aria-expanded]="!folded()" [attr.aria-label]="(folded() ? 'Unfold' : 'Fold') | t" [title]="(folded() ? 'Unfold' : 'Fold') | t">{{ folded() ? '▢' : '–' }}</button>
        <button type="button" (click)="zones.open.set(false)" [attr.aria-label]="'Close this window' | t" [title]="'Close' | t">✕</button></header>
      <div class="mw__body">
        @if (found.error()) { <p role="status">{{ 'The noise zones could not be read.' | t }}</p><button type="button" class="nz__again" (click)="found.reload()">{{ 'Retry' | t }}</button> }
        @else if (set(); as s) {
          <div class="nz__choice" role="group" [attr.aria-label]="'Noise zones' | t">
            @for (x of sets(); track x.id) { <button type="button" [attr.aria-pressed]="x.id === s.id" (click)="chosen.set(x.id)">{{ setName(x) }}</button> }
          </div>
          @if (approvedOn(s); as day) { <p><strong>{{ 'Approved on {0}: the traffic has changed since.' | t:day }}</strong></p> }
          <p class="nz__note">{{ setAbout(s) }}</p>
          <table>
            <thead class="nz__hidden"><tr><th scope="col">{{ 'Zone' | t }}</th><th scope="col">{{ 'Level' | t }}</th></tr></thead>
            <tbody>
              @for (b of s.bands; track b.id) {
                <tr [class.is-here]="here() === b"><th scope="row"><i [style.--c]="zoneColour(s, b)"></i>{{ bandName(s, b) }}</th><td>{{ bandLevel(b) }}</td></tr>
              }
            </tbody>
          </table>
          <p class="nz__note">{{ (s.id === 'bxl' ? 'The most noise of one aircraft as it passes.' : 'Lden: the level of a whole year, where the evening and the night count more.') | t }}</p>
          <p class="nz__here">@if (here(); as h) { <strong>{{ bandName(s, h) }}</strong> {{ bandLevel(h) }} } @else if (here() === null) { {{ 'Outside these zones.' | t }} } @else { {{ 'Point at a place on the map to read its zone.' | t }} }</p>
          @for (p of publishedOn(s); track p.day) { <p class="nz__note">{{ 'Published on {0}: {1}.' | t:p.day:p.zones }}</p> }
          @if (officialNote(s); as note) { <p class="nz__note">{{ note }}</p> }
          <p class="nz__note">{{ 'Source:' | t }} <a [href]="s.source.url" target="_blank" rel="noopener">{{ s.source.name }}</a> ({{ s.source.licence }})</p>
        } @else { <p role="status">{{ 'Loading…' | t }}</p> }
      </div>
    </section>`,
  styleUrls: ['../../services/map-window.scss', './noise-zones-window.component.scss'],
  host: { '[class.is-folded]': 'folded()' },
})
export class NoiseZonesWindowComponent {
  readonly zones = inject(NoiseZonesService);
  readonly map   = input<L.Map | null>(null);

  readonly found  = resource({ loader: () => this.zones.of(airportCode()) });
  readonly sets   = computed(() => this.found.hasValue() ? this.found.value()?.sets ?? [] : []);
  readonly chosen = signal<ZoneSetId | null>(null);
  readonly set    = computed(() => this.sets().find(s => s.id === this.chosen()) ?? this.sets()[0] ?? null);
  /** On a phone, the zones first. */
  readonly folded = signal(innerWidth <= 640);

  private readonly at = signal<{ lat: number; lon: number } | null>(null);
  /** undefined: no place pointed at yet; null: outside every zone. */
  readonly here = computed<ZoneBand | null | undefined>(() => { const s = this.set(), at = this.at(); return s && at ? bandAt(s, at) : undefined; });

  readonly setName = setName; readonly setAbout = setAbout; readonly bandName = bandName; readonly bandLevel = bandLevel;
  readonly zoneColour = zoneColour; readonly publishedOn = publishedOn; readonly approvedOn = approvedOn; readonly officialNote = officialNote;

  private layer?: NoiseZonesLayer;
  private on: L.Map | null = null;
  private readonly point = (e: L.LeafletMouseEvent) => this.at.set({ lat: e.latlng.lat, lon: e.latlng.lng });

  constructor() {
    effect(() => {
      const on = this.map();
      if (on !== this.on) { this.leave(); this.on = on; if (on) { this.layer = new NoiseZonesLayer(on); on.on('mousemove', this.point).on('click', this.point); } }
      const s = this.set();
      if (s) this.layer?.show(s); else this.layer?.remove();
    });
    inject(DestroyRef).onDestroy(() => this.leave());
  }

  private leave(): void { this.layer?.remove(); this.layer = undefined; this.on?.off('mousemove', this.point).off('click', this.point); }
}

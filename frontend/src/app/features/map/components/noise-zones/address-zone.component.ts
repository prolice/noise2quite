import { ChangeDetectionStrategy, Component, computed, inject, input, resource } from '@angular/core';
import { airportCode } from '../../../../core/airport/airport-choice';
import { TextPipe, tr } from '../../../../core/i18n/i18n';
import { NoiseZonesService, ZoneSet, bandAt, bandLevel, bandName, isPlan, setName } from '../../services/noise-zones';

/** In the window of an address: its official noise zone. Found in the browser: the address is sent nowhere for it. */
@Component({
  selector: 'app-address-zone',
  standalone: true,
  imports: [TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (lines().length) {
      <h4>{{ 'Noise zones' | t }} · {{ icao() }}</h4>
      <dl>@for (l of lines(); track l.name) { <div><dt>{{ l.name }}</dt><dd>{{ l.zone }} @if (l.level) { <small>{{ l.level }}</small> }</dd></div> }</dl>
      @if (plan()) { <p>{{ 'For information only: for a given house, only a letter signed by SOWAER is official.' | t }}</p> }
      @if (here() && !zones.open()) { <button type="button" (click)="zones.open.set(true)">{{ 'Show the zones on the map' | t }}</button> }
    }`,
  styles: [`
    :host { display: grid; gap: 0.3rem; padding: 0.6rem 0.75rem; border-top: 1px solid var(--adr-line); }
    :host(.is-empty) { display: none; }
    h4, p, dl, dd { margin: 0; }
    h4 { font-size: 0.8rem; color: var(--adr-ink); }
    dl div { display: flex; align-items: baseline; justify-content: space-between; gap: 0.6rem; padding: 0.22rem 0; }
    dt { font-size: 0.74rem; color: var(--adr-mid); }
    dd { text-align: right; font-size: 0.82rem; font-weight: 700; color: var(--adr-ink); }
    small { font-size: 0.66rem; font-weight: 400; color: var(--adr-soft); }
    p { font-size: 0.68rem; color: var(--adr-soft); }
    button { justify-self: start; min-height: 28px; padding: 0; border: 0; background: none; color: var(--adr-ink); font: 600 0.74rem/1.2 inherit; font-family: inherit; text-decoration: underline; cursor: pointer; }
    button:focus-visible { outline: 2px solid #3b82f6; outline-offset: 2px; }
  `],
  host: { '[class.is-empty]': '!lines().length' },
})
export class AddressZoneComponent {
  readonly zones = inject(NoiseZonesService);
  readonly place = input.required<{ lat: number; lon: number }>();
  /** The airport whose zones are looked at: that of the flights counted at this address. */
  readonly icao  = input.required<string>();

  private readonly found = resource({ params: () => this.icao(), loader: ({ params }) => this.zones.of(params) });
  private readonly sets  = computed<ZoneSet[]>(() => this.found.hasValue() ? this.found.value()?.sets ?? [] : []);
  readonly lines = computed(() => this.sets().flatMap(s => {
    const band = bandAt(s, this.place());
    if (band) return [{ name: setName(s), zone: s.id === 'lden' ? bandLevel(band) : bandName(s, band), level: s.id === 'lden' ? 'Lden' : bandLevel(band) }];
    // The zones of Brussels are a matter of region, not of noise: nothing to say elsewhere.
    return s.id === 'bxl' ? [] : [{ name: setName(s), zone: tr('Outside the zones'), level: tr('under {0} dB(A)', Math.min(...s.bands.map(b => b.min!))) }];
  }));
  readonly plan = computed(() => this.sets().some(isPlan));
  /** The map shows the zones of its own airport only. */
  readonly here = computed(() => this.icao() === airportCode());
}

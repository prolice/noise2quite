import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Input, OnDestroy, OnInit, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import * as L from 'leaflet';
import { firstValueFrom } from 'rxjs';
import { airportCode } from '../../../../core/airport/airport-choice';
import { TextPipe, tenth, tr } from '../../../../core/i18n/i18n';
import { ActiveAirportDto } from '../../../../core/models/airport.models';
import { AddressReport } from '../../../../core/models/history.models';
import { AirportService } from '../../../../core/services/airport.service';
import { ApiService } from '../../../../core/services/api.service';
import { makePdf } from '../../report/make-report';
import { NoiseReport, buildReport } from '../../report/noise-report';
import { PlaceFound } from '../../services/address-search';
import { airportClock, dayLabel } from '../../services/airport-time';
import { MapSceneService } from '../../services/map-scene.service';
import { AddressAircraftComponent } from '../address-aircraft/address-aircraft.component';
import { AddressZoneComponent } from '../noise-zones/address-zone.component';

/** Further from an airport, some of the aircraft heard are not recorded. The server refuses it too. */
export const MAX_KM = 25;

/** The airport whose flights tell about this place: that of the page when it is close enough, else the nearest one. */
export function airportFor(place: { lat: number; lon: number }, all: readonly Pick<ActiveAirportDto, 'icao' | 'lat' | 'lon'>[], current = airportCode()): string | null {
  const km = (a: { lat: number; lon: number }) =>
    Math.hypot(a.lat - place.lat, (a.lon - place.lon) * Math.cos((a.lat + place.lat) / 2 * Math.PI / 180)) * 111.195;
  const near = all.filter(a => km(a) <= MAX_KM).sort((a, b) => km(a) - km(b));
  return (near.find(a => a.icao === current) ?? near[0])?.icao ?? null;
}

/** Under an address found by the search: what flew over it on the last recorded day, in decibels, and its report. */
@Component({
  selector: 'app-address-report',
  standalone: true,
  imports: [AddressAircraftComponent, AddressZoneComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (scene; as s) { <app-address-aircraft [place]="place" [scene]="s" [map]="map" /> }
    @if (near(); as icao) { <app-address-zone [place]="place" [icao]="icao" /> }
    <div class="day">
    @if (found(); as f) {
      <details [open]="!beside()"><summary><h4>{{ 'Aircraft on {0}' | t:day() }}</h4></summary>
      <dl>
        <div [title]="'Overhead: seen at more than {0}° above the horizon and lower than {1} m.' | t:tenth(f.answer.overhead.minDeg):f.answer.overhead.maxHeightM"><dt>{{ 'Aircraft overhead' | t }}</dt><dd>{{ f.answer.overhead.total }} <small>{{ '{0} at night' | t:f.answer.overhead.night }}</small></dd></div>
        <div><dt>{{ 'Aircraft heard, {0} dB(A) or more' | t:45 }}</dt><dd>{{ f.report.passes.length }}</dd></div>
        <div><dt>{{ 'Of which {0} dB(A) or more' | t:60 }}</dt><dd>{{ above(f.report, 60) }}</dd></div>
        @if (loudest(); as l) { <div><dt>{{ 'The loudest (LAmax)' | t }}</dt><dd>{{ l.level }} dB(A) <small>{{ 'at {0}' | t:l.time }}</small></dd></div> }
        <div><dt>{{ 'Level of the day (Lden)' | t }}</dt><dd>{{ level(f.report.levels.lden) }}</dd></div>
        <div><dt>{{ 'Level at night (Lnight)' | t }}</dt><dd>{{ level(f.report.levels.night) }}</dd></div>
      </dl>
      @if (known() < 99) { <p class="warn">{{ 'Flights are known for {0} % of that day only.' | t:known() }}</p> }
      <button type="button" [disabled]="busy()" (click)="download()">{{ busy() ? progress() : ('Noise report of that day (PDF)' | t) }}</button>
      @if (failure(); as text) { <p class="warn" role="alert">{{ text }}</p> }
      </details>
      <p>{{ 'Computed from the flights recorded around {0}, not measured.' | t:around() }}</p>
    } @else if (failure(); as text) {
      <p class="warn" role="alert">{{ text }}</p>
      @if (again()) { <button type="button" (click)="load()">{{ 'Retry' | t }}</button> }
    } @else {
      <p role="status">{{ 'Computing the noise at this address…' | t }}</p>
    }
    </div>
  `,
  styles: [`
    :host, :host * { box-sizing: border-box; }
    h4, p, dl, dd { margin: 0; }
    h4 { display: inline; font-size: 0.8rem; color: var(--adr-ink); }
    summary { padding-bottom: 0.3rem; cursor: pointer; color: var(--adr-soft); } details > * + button, details > * + p { margin-top: 0.45rem; } details button { width: 100%; }
    summary:focus-visible { outline: 2px solid #3b82f6; outline-offset: 1px; }
    :host { display: block; }
    .day { display: grid; gap: 0.45rem; padding: 0.6rem 0.75rem 0.75rem; border-top: 1px solid var(--adr-line); }
    dl div { display: flex; align-items: baseline; justify-content: space-between; gap: 0.6rem; padding: 0.22rem 0; border-top: 1px solid var(--adr-line); }
    dt { font-size: 0.74rem; color: var(--adr-mid); }
    dd { flex-shrink: 0; text-align: right; font-size: 0.82rem; font-weight: 700; color: var(--adr-ink); font-variant-numeric: tabular-nums; }
    small { font-size: 0.66rem; font-weight: 400; color: var(--adr-soft); }
    p { font-size: 0.68rem; color: var(--adr-soft); }
    .warn { font-size: 0.74rem; color: var(--adr-mid); }
    button { min-height: 34px; padding: 0 0.7rem; font: 600 0.76rem/1.2 inherit; font-family: inherit; color: #fff; background: #1d4ed8; border: 1px solid #3b82f6; border-radius: 7px; cursor: pointer; }
    button:hover:enabled { background: #1e40af; }
    button:disabled { cursor: default; opacity: 0.7; }
    button:focus-visible { outline: 2px solid var(--adr-ink); outline-offset: 2px; }
  `],
})
export class AddressReportComponent implements OnInit, OnDestroy {
  @Input({ required: true }) place!: PlaceFound;
  /** The aircraft on the map, when the address is shown there. */
  @Input() scene: MapSceneService | null = null;
  @Input() map: L.Map | null = null;
  /** Keeps the window on the screen: the map goes to the aircraft chosen. */
  @Input() hold: () => void = () => { /* nothing to hold */ };
  @Input() resized: () => void = () => { /* nothing to move */ };

  private readonly api      = inject(ApiService);
  private readonly airports = inject(AirportService);
  private readonly host     = inject<ElementRef<HTMLElement>>(ElementRef);

  private readonly aircraft = viewChild(AddressAircraftComponent);
  /** An aircraft is chosen: the day makes room for it. */
  readonly beside = computed(() => !!this.aircraft()?.seen());
  private held = false;

  readonly found    = signal<{ answer: AddressReport; report: NoiseReport } | null>(null);
  readonly near     = signal<string | null>(null);
  readonly failure  = signal<string | null>(null);
  readonly again    = signal(false);
  readonly busy     = signal(false);
  readonly progress = signal('');
  readonly tenth    = tenth;
  private closed = false;
  private height = 0;

  readonly day     = computed(() => dayLabel(this.found()!.answer.date));
  readonly known   = computed(() => { const r = this.found()!.report; return Math.floor(r.knownS / (r.toUtc - r.fromUtc) * 100); });
  readonly loudest = computed(() => {
    const { report, answer } = this.found()!;
    if (!report.passes.length) return null;
    const top = report.passes.reduce((a, b) => b.lmax_dB > a.lmax_dB ? b : a);
    return { level: tenth(top.lmax_dB), time: airportClock(Date.parse(top.loudestUtc) / 1000, answer.timezone).slice(0, 5) };
  });

  /** "Charleroi (EBCI)": it may not be the airport of the page. */
  readonly around  = computed(() => {
    const code = this.found()!.answer.airport, city = this.airports.choice().find(a => a.icao === code)?.city;
    return city ? `${city} (${code})` : code;
  });

  constructor() {
    const left = inject(DestroyRef);
    effect(() => { if (this.beside() && !this.held) { this.held = true; untracked(() => this.hold()); } });
    // The popup grows upwards: the map moves when it would leave the screen.
    afterNextRender(() => {
      const watch = new ResizeObserver(() => requestAnimationFrame(() => {   // moving it here would change its size again
        const height = this.host.nativeElement.offsetHeight;
        if (!this.closed && height !== this.height) { this.height = height; this.resized(); }
      }));
      watch.observe(this.host.nativeElement);
      left.onDestroy(() => watch.disconnect());
    });
  }

  ngOnInit(): void { void this.load(); }
  ngOnDestroy(): void { this.closed = true; }

  above(report: NoiseReport, threshold: number): number {
    const a = report.above.find(x => x.threshold === threshold)!;
    return a.day + a.evening + a.night;
  }
  level(x: number | null): string { return x === null ? '–' : `${tenth(x)} dB(A)`; }

  async load(): Promise<void> {
    this.failure.set(null);
    this.again.set(false);
    try {
      const all = this.airports.choice().length ? this.airports.choice() : await firstValueFrom(this.api.getAirports());
      const airport = airportFor(this.place, all);
      if (!airport) return this.failure.set(tr('This address is more than {0} km from the airports of this site: the flights around it are not recorded.', MAX_KM));
      this.near.set(airport);
      const answer = await firstValueFrom(this.api.getAddressReport(this.place.lat, this.place.lon, airport));
      if (this.closed) return;
      const station = {
        id: this.place.title, name: this.place.town === this.place.title ? '' : this.place.town, lat: this.place.lat, lon: this.place.lon,
        halfAngleDeg: answer.coneHalfAngleDeg, lengthKm: answer.coneLengthKm, overhead: answer.overhead,
      };
      this.found.set({ answer, report: buildReport(station, answer.airport, answer.timezone, [answer.noise]) });
    } catch (error) {
      const status = error instanceof HttpErrorResponse ? error.status : 0;
      this.again.set(![400, 404, 503].includes(status));
      this.failure.set(status === 404 ? tr('No recent day is recorded around this address yet.')
        : status === 503 ? tr('Many addresses were asked today. Try again tomorrow.')
        : status === 429 ? tr('You asked for many addresses. Try again in an hour.')
        : tr('The noise at this address could not be computed. Try again in a moment.'));
    }
  }

  /** Nothing is computed again: the PDF is written here, with what the popup already holds. */
  async download(): Promise<void> {
    const { answer, report } = this.found()!;
    this.busy.set(true);
    this.failure.set(null);
    try {
      const pdf = await makePdf(this.api, report, [answer.noise], text => this.progress.set(text), () => this.closed, answer.airport);
      pdf?.save(`noise-report_address_${answer.date}.pdf`);
    } catch (error) {
      console.error('[AddressReport]', error);
      this.failure.set(tr('The report could not be made. Try again in a moment.'));
    } finally { this.busy.set(false); }
  }
}

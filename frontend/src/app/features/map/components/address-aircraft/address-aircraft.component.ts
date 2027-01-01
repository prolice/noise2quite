import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, effect, inject, input, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import * as L from 'leaflet';
import { TextPipe, figure, tenth } from '../../../../core/i18n/i18n';
import { HistoryTrack } from '../../../../core/models/history.models';
import { ApiService } from '../../../../core/services/api.service';
import { InterpolatedAircraft } from '../../services/aircraft-interpolation.service';
import { PlaceFound } from '../../services/address-search';
import { airportClock } from '../../services/airport-time';
import { directionText, distanceText, sightOf } from '../../services/distance';
import { paneOf } from '../../services/map-panes';
import { MapSceneService } from '../../services/map-scene.service';
import { NOISE_COLOURS, noiseCategory } from '../../services/noise-level';
import { ReplayService, closestTime, stateAt } from '../../services/replay.service';
import { levelAt, loudestOf } from '../../services/sky-pass';
import { TrackHistoryService } from '../../services/track-history.service';
import { ON_SKY, SkyDomeComponent } from '../sky-dome/sky-dome.component';

const PANE = 'measurePane';
const COLOUR = '#be185d';
/** The figures change four times per second: faster, they cannot be read. */
const SHOW_EVERY_MS = 250;

/**
 * The selected aircraft seen from an address: how far, where to look and how loud, at the moment shown. In the tracks of a day,
 * where nothing moves, the moment is that when the flight was the closest, or another one chosen on the curve of its noise.
 * A line joins them on the map, in the colour of the noise.
 */
@Component({
  selector: 'app-address-aircraft',
  standalone: true,
  imports: [SkyDomeComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (seen(); as s) {
      <h4>✈ {{ s.name }} <small>{{ (closest() ? 'at {0}, when it was the closest' : 'at {0}') | t:s.time }}</small></h4>
      @if (past()) {
        @if (heard.error()) { <p role="status">{{ 'The noise of this aircraft at this address could not be computed.' | t }}</p> }
        @else {
          <div class="stage">
            <app-sky-dome [place]="place()" [flight]="flight()" [heard]="answer()" [at]="still() ? s.utc : null" [timezone]="timezone()" (moment)="goTo($event)" />
            <div class="now">{{ 'Noise of this aircraft here' | t }}
              @if (level() !== null) { <strong [style.color]="colour()">{{ tenth(level()!) }}<small> dB(A)</small></strong> }
              @else if (answer()) { <b [title]="'Too far, or too low above the horizon.' | t">{{ 'not heard' | t }}</b> } @else { <b>…</b> }</div>
            @if (loudest(); as l) { <div class="top">{{ 'Its loudest here' | t }}<b>{{ tenth(l.level) }} dB(A)</b><span>{{ s.before === null ? ('at {0}' | t:clock(l.utc)) : ('in {0} s' | t:s.before) }}</span></div> }
          </div>
        }
      }
      <dl>
        <div><dt>{{ 'Direct distance (3D)' | t }}</dt><dd>{{ s.sight.up ? distance(s.sight.up.direct_m) : '–' }}</dd></div>
        <div><dt>{{ 'Distance on the ground (2D)' | t }}</dt><dd>{{ distance(s.sight.ground_m) }}</dd></div>
        <div><dt>{{ 'Height above the address' | t }}</dt><dd>{{ s.sight.up ? distance(s.sight.up.height_m) : '–' }}</dd></div>
        <div [title]="'0° is the horizon, 90° is straight above.' | t"><dt>{{ 'Angle above the horizon' | t }}</dt><dd>{{ s.sight.up ? whole(s.sight.up.angle_deg) + '°' : '–' }}</dd></div>
        <div class="wide"><dt>{{ 'Where to look' | t }}</dt><dd><i [style.transform]="'rotate(' + s.sight.bearing_deg + 'deg)'" aria-hidden="true">↑</i>{{ direction(s.sight.bearing_deg) }}</dd></div>
      </dl>
    } @else {
      <p>✈ {{ 'Select an aircraft on the map: its distance, its angle and its noise at this address are shown here.' | t }}</p>
    }`,
  styles: `
    :host, :host * { box-sizing: border-box; }
    :host { display: grid; gap: .5rem; padding: .6rem .75rem; border-top: 1px solid var(--adr-line); background: var(--adr-over); }
    h4, p, dl, dd { margin: 0; }
    h4 { font-size: .8rem; color: var(--adr-ink); }
    .stage { position: relative; margin: 0 -.75rem; }
    .now, .top { position: absolute; top: .45rem; display: grid; font-size: .66rem; line-height: 1.25; color: #fff; text-wrap: balance; pointer-events: none; text-shadow: 0 0 3px #020617, 0 1px 4px #020617; }
    .now { left: .6rem; max-width: 6.4rem; } .top { right: .6rem; max-width: 5.4rem; text-align: right; }
    .now strong { font-size: 1.75rem; line-height: 1.1; white-space: nowrap; font-variant-numeric: tabular-nums; } .now strong small { font-size: .66rem; color: #fff; }
    .stage b { font-size: .86rem; } .stage span, .stage b { font-variant-numeric: tabular-nums; }
    dl { display: grid; grid-template-columns: repeat(6, 1fr); gap: .35rem; }
    dl div { display: flex; flex-direction: column; justify-content: space-between; grid-column: span 2; gap: .15rem; padding: .35rem .45rem; background: var(--adr-bg); border: 1px solid var(--adr-line); border-radius: 8px; }
    dl .wide { grid-column: span 4; }
    dt { font-size: .66rem; line-height: 1.25; color: var(--adr-mid); }
    dd { font-size: .92rem; font-weight: 700; color: var(--adr-ink); font-variant-numeric: tabular-nums; white-space: nowrap; }
    i { display: inline-block; margin-right: .3rem; font-style: normal; color: #be185d; }
    h4 small { font-size: .68rem; font-weight: 400; color: var(--adr-soft); }
    p { font-size: .7rem; color: var(--adr-mid); }`,
})
export class AddressAircraftComponent implements OnInit {
  readonly place = input.required<PlaceFound>();
  readonly scene = input.required<MapSceneService>();
  readonly map   = input<L.Map | null>(null);
  private readonly api     = inject(ApiService);
  private readonly replay  = inject(ReplayService);
  private readonly history = inject(TrackHistoryService);
  private readonly left    = inject(DestroyRef);

  readonly distance  = distanceText;
  readonly direction = directionText;
  readonly tenth     = tenth;
  readonly whole     = (x: number) => figure(Math.round(x));

  private readonly chosen = computed(() => this.scene().selected() ?? this.scene().pinned());
  /** Nothing moves in the tracks of a day. */
  readonly still = computed(() => this.scene().mode() === 'tracks');
  readonly past  = computed(() => this.scene().mode() !== 'live');
  /** In the replay, the flight that the aircraft is making now: it can make several in a day. */
  private readonly playing = signal<HistoryTrack | null>(null);
  readonly flight = computed(() => this.still() ? this.history.selected() : this.playing());
  /** In the tracks, the moment chosen on the curve of a flight. */
  private readonly picked  = signal<{ flight: string; utc: number } | null>(null);
  private readonly asked   = computed(() => { const p = this.picked(), f = this.flight(); return p && f && p.flight === f.id ? p.utc : null; });
  readonly closest  = computed(() => this.still() && this.asked() === null);
  readonly timezone = computed(() => { this.shown(); return this.scene().moment().timezone; });
  private readonly moving  = signal<{ state: InterpolatedAircraft; utc: number } | null>(null);
  private readonly shown   = computed(() => {
    if (!this.still()) return this.moving();
    const flight = this.flight(), { lat, lon } = this.place(), utc = flight && (this.asked() ?? closestTime(flight, lat, lon)), state = flight && utc !== null ? stateAt(flight, utc) : null;
    return state && utc !== null ? { state, utc } : null;
  });

  /** One question for a whole flight: its level of each second is then already there. */
  readonly heard = rxResource({
    params: () => { const f = this.flight(); return f ? { icao24: f.icao24, start: f.startUtc, lat: this.place().lat, lon: this.place().lon } : undefined; },
    stream: ({ params: p }) => this.api.getFlightAtPlace(p.lat, p.lon, p.icao24, p.start),
  });
  readonly answer = computed(() => this.heard.hasValue() ? this.heard.value() : null);
  readonly level   = computed(() => { const a = this.answer(), s = this.shown(); return a && s ? levelAt(a, s.utc) : null; });
  readonly loudest = computed(() => { const a = this.answer(); return a && loudestOf(a); });
  readonly colour  = computed(() => { const l = this.level(); return l === null ? null : ON_SKY[noiseCategory(l)]; });
  readonly seen = computed(() => {
    const s = this.shown(), top = this.loudest(), wait = s && top && !this.still() ? Math.ceil(top.utc - s.utc) : 0;
    return s && { utc: s.utc, before: wait > 0 && wait < 100 ? wait : null, name: s.state.callsign?.trim() || s.state.icao24.toUpperCase(), time: this.clock(s.utc), sight: sightOf(this.place(), s.state, s.state.baroAltitude, this.answer()?.groundM ?? null) };
  });

  /** A moment chosen on the curve: the replay goes there. */
  goTo(utc: number): void {
    const flight = this.flight();
    if (!this.still()) this.replay.seek(utc);
    else if (flight) this.picked.set({ flight: flight.id, utc });
  }

  clock(utc: number): string { return airportClock(utc, this.scene().moment().timezone); }

  private line: L.Polyline | null = null;
  private dot: L.CircleMarker | null = null;
  private shownAt = 0;

  constructor() {
    effect(() => { if (this.still()) { const s = this.shown(); this.join(s?.state ?? null); } });
    effect(() => this.tint(this.shown() ? this.level() : null));
    this.left.onDestroy(() => this.join(null));
  }

  ngOnInit(): void {
    const map = this.map(), { lat, lon } = this.place();
    if (map) {
      paneOf(map, PANE);
      const dot = this.dot = L.circleMarker([lat, lon], { pane: PANE, interactive: false, color: COLOUR, weight: 3, radius: 6, fillColor: '#fff', fillOpacity: 1 }).addTo(map);
      this.left.onDestroy(() => dot.remove());
    }
    this.left.onDestroy(this.scene().onFrame(({ states }) => {
      if (this.still()) return;
      const icao24 = this.chosen(), state = (icao24 && states.find(a => a.icao24 === icao24)) || null;
      this.join(state);
      const now = performance.now();
      if (!!state === !!this.moving() && state?.icao24 === this.moving()?.state.icao24 && now - this.shownAt < SHOW_EVERY_MS) return;
      this.shownAt = now;
      this.playing.set(state && this.scene().mode() === 'replay' ? this.replay.flightOf(state.icao24) ?? null : null);
      this.moving.set(state && { state: { ...state }, utc: this.scene().moment().utc });
    }));
  }

  /** The line from the address to the aircraft, with the distance along the ground. */
  private join(to: { lat: number; lon: number } | null): void {
    const map = this.map();
    if (!to || !map) { this.line?.remove(); this.line = null; return; }
    const { lat, lon } = this.place(), ends: L.LatLngExpression[] = [[lat, lon], [to.lat, to.lon]];
    if (!this.line) this.line = L.polyline(ends, { pane: PANE, interactive: false, color: COLOUR, weight: 2.5, dashArray: '7 5' }).addTo(map);
    else this.line.setLatLngs(ends);
  }

  /** On the map, the line and the address take the colour of the noise, which runs from the aircraft to the address. */
  private tint(level: number | null): void {
    const color = level === null ? COLOUR : NOISE_COLOURS[noiseCategory(level)];
    this.line?.setStyle({ color });
    this.dot?.setStyle({ color });
    this.line?.getElement()?.classList.toggle('sound-line', level !== null);
  }
}

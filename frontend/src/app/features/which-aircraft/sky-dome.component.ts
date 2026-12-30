import { ChangeDetectionStrategy, Component, Input, computed, signal, output } from '@angular/core';
import { TextPipe } from '../../core/i18n/i18n';
import { PlaceAircraft } from '../../core/models/history.models';
import { momentAt, skyLine } from './sky-path';

const R = 100;

/** The whole sky above a place, laid flat: straight up in the middle, the horizon around, the north above as on the map. */
@Component({
  selector: 'app-sky-dome',
  standalone: true,
  imports: [TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg viewBox="-116 -116 232 232" role="group" [attr.aria-label]="'The sky above this place, with the way of each aircraft' | t">
      <defs><radialGradient id="sky-dome"><stop offset="0" stop-color="#3f7fd6"/><stop offset=".62" stop-color="#1f4488"/><stop offset="1" stop-color="#0d1f4a"/></radialGradient></defs>
      <circle r="100" fill="url(#sky-dome)"/>
      <circle class="over" [attr.r]="overhead()"/>
      <circle class="ring" r="66.7"/><circle class="ring" r="33.3"/><path class="ring" d="M-100 0H100M0 -100V100"/>
      <text class="deg" x="2" y="-68.5">30°</text><text class="deg" x="2" y="-35">60°</text>
      <text y="-104">{{ 'N|north' | t }}</text><text x="108" y="4">{{ 'E|east' | t }}</text><text y="113">{{ 'S|south' | t }}</text><text x="-108" y="4">{{ 'W|west' | t }}</text>
      @for (w of ways(); track w.id) {
        <path class="way" [class.way--best]="w.id === selected()" [attr.d]="w.d"/>
        <path class="hit" [attr.d]="w.d" (click)="choose.emit(w.id)"/>
      }
      @for (p of planes(); track p.id) {
        <g class="plane" [class.plane--best]="p.id === selected()" [attr.transform]="'translate(' + p.x + ' ' + p.y + ')'">
          @if (p.loud) { <circle class="loud" r="9"/> }
          <path [attr.transform]="'rotate(' + p.heading + ')'" d="M0 -9 q2 2 2 5 l8 6 v2.4 l-8 -2.4 v4.6 l2.6 2 v1.8 l-4.6 -1.4 l-4.6 1.4 v-1.8 l2.6 -2 v-4.6 l-8 2.4 v-2.4 l8 -6 q0 -3 2 -5z"/>
          <text x="11" y="-7">{{ p.name }}</text>
        </g>
      }
      <circle class="you" r="2.6"/>
    </svg>`,
  styles: `
    :host { display: block; } svg { display: block; width: 100%; max-width: 380px; margin: 0 auto; overflow: visible; }
    text { fill: currentColor; font-size: 9px; font-weight: 700; text-anchor: middle; }
    .ring { fill: none; stroke: #fff; stroke-opacity: .22; stroke-width: .7; } .deg { fill: #fff; font-size: 6.5px; font-weight: 400; text-anchor: start; opacity: .75; }
    .over { fill: #fff; fill-opacity: .1; stroke: #ffd166; stroke-width: 1; stroke-dasharray: 3 3; }
    .way { fill: none; stroke: #b9d4ff; stroke-opacity: .55; stroke-width: 1.4; stroke-linecap: round; }
    .way--best { stroke: #ffd166; stroke-opacity: 1; stroke-width: 2.6; } .hit { fill: none; stroke: transparent; stroke-width: 12; cursor: pointer; }
    .plane { pointer-events: none; } .plane > path { fill: #d6e6ff; stroke: #0d1f4a; stroke-width: .7; } .plane text { fill: #fff; font-size: 7.5px; text-anchor: start; paint-order: stroke; stroke: #0d1f4a; stroke-width: 2.4; }
    .plane--best > path { fill: #ffd166; }
    .loud { fill: none; stroke: #ffd166; stroke-width: 1.6; animation: loud 1.1s ease-out infinite; } @keyframes loud { from { r: 6px; opacity: 1; } to { r: 26px; opacity: 0; } }
    .you { fill: #fff; } @media (prefers-reduced-motion: reduce) { .loud { animation: none; } }`,
})
export class SkyDomeComponent {
  @Input({ required: true, alias: 'aircraft' }) set _aircraft(v: readonly PlaceAircraft[]) { this.aircraft.set(v); }
  readonly aircraft = signal<readonly PlaceAircraft[]>([]);
  @Input({ required: true, alias: 'lat' }) set _lat(v: number) { this.lat.set(v); }
  readonly lat = signal<number>(0);
  @Input({ required: true, alias: 'lon' }) set _lon(v: number) { this.lon.set(v); }
  readonly lon = signal<number>(0);
  /** The time shown (Unix seconds). */
  @Input({ required: true, alias: 'now' }) set _now(v: number) { this.now.set(v); }
  readonly now = signal<number>(0);
  @Input({ alias: 'selected' }) set _selected(v: string | null) { this.selected.set(v); }
  readonly selected = signal<string | null>(null);
  /** From which angle above the horizon it is overhead. */
  @Input({ required: true, alias: 'angle' }) set _angle(v: number) { this.angle.set(v); }
  readonly angle = signal<number>(0);
  readonly choose   = output<string>();

  readonly overhead = computed(() => R * (1 - this.angle() / 90));
  readonly ways     = computed(() => this.aircraft().map(a => ({ id: a.id, d: skyLine(a.path, this.lat(), this.lon(), R) })).filter(w => w.d)
    // The one chosen is above the others.
    .sort((a, b) => +(a.id === this.selected()) - +(b.id === this.selected())));
  readonly planes   = computed(() => this.aircraft().flatMap(a => {
    const m = momentAt(a.path, this.now(), this.lat(), this.lon());
    return m && m.elevation >= 0 ? [{ id: a.id, name: a.callsign || a.registration || a.icao24.toUpperCase(), x: m.sky.x * R, y: m.sky.y * R, heading: m.heading, loud: a.loudestUtc !== null && Math.abs(a.loudestUtc - this.now()) < 12 }] : [];
  }));
}

import { ChangeDetectionStrategy, Component, Input, computed, signal } from '@angular/core';
import { TextPipe } from '../../core/i18n/i18n';
import { BusyLevel, ForecastBlock, ForecastCell, RunwayPlace } from '../../core/models/forecast.models';
import { sunAt } from '../map/three-d/sun';

export const LEVEL_COLOURS: Record<BusyLevel, string> = { Calm: '#5fc98a', Medium: '#f5c542', Busy: '#f4744d' };

type Rgb = [number, number, number];
const SKIES: { altitude: number; top: Rgb; low: Rgb }[] = [
  { altitude: -12, top: [6, 11, 32],    low: [24, 36, 78] },
  { altitude: -3,  top: [38, 48, 102],  low: [214, 116, 92] },
  { altitude: 3,   top: [84, 122, 190], low: [250, 190, 130] },
  { altitude: 12,  top: [84, 160, 230], low: [208, 233, 252] },
];

/** Colours of the sky for this height of the sun (degrees). */
export function skyOf(altitude: number): { top: string; low: string; night: number } {
  const above = SKIES.findIndex(s => s.altitude >= altitude);
  const a = SKIES[Math.max(0, above < 0 ? SKIES.length - 1 : above - 1)], b = SKIES[above < 0 ? SKIES.length - 1 : above];
  const part = b.altitude === a.altitude ? 0 : (altitude - a.altitude) / (b.altitude - a.altitude);
  const mix  = (x: Rgb, y: Rgb) => `rgb(${x.map((n, i) => Math.round(n + (y[i] - n) * part)).join(' ')})`;
  return { top: mix(a.top, b.top), low: mix(a.low, b.low), night: Math.max(0, Math.min(1, -altitude / 10)) };
}

const W = 640, GROUND = 178, LOOP_S = 12, MOST = 30;
/** Drawn towards the right: turned over for the other direction. */
/** Not all climb the same: many on one line would look like a queue. */
const takeoff = (n: number) => `M210 ${GROUND} L${300 + n % 3 * 24} ${GROUND} Q420 ${GROUND - 4} 690 ${[30, 84, 4, 58][n % 4]}`;
const LANDING = `M-50 62 L300 ${GROUND - 4} L430 ${GROUND}`;

/** The wind seen from the south: to the right when it blows to the east. Faster when it is stronger (s to cross the picture). */
export function gustsOf(b: ForecastBlock | null): { right: boolean; pace: number } | null {
  if (!b?.windKt || b.windFromDeg === null) return null;
  const east = -b.windKt * Math.sin(b.windFromDeg * Math.PI / 180);
  return { right: east >= 0, pace: Math.max(1.6, Math.min(14, 60 / Math.max(3, Math.abs(east)))) };
}

export const towardsWest = (b: ForecastBlock | null, r: RunwayPlace): boolean => (b?.runway === r.other ? r.bearing + 180 : r.bearing) % 360 >= 180;

/** One for each aircraft expected, on its way up or down, spread over the loop. None when the direction is not sure. */
export function planesOf(c: ForecastCell | null, b: ForecastBlock | null): { climbs: boolean; path: string; at: number }[] {
  if (!c?.passes || !b?.runway) return [];
  const all = Math.max(1, (c.takeoffs ?? 0) + (c.landings ?? 0)), shown = Math.min(MOST, c.passes), up = Math.round(shown * (c.takeoffs ?? 0) / all);
  return Array.from({ length: shown }, (_, i) => {
    const climbs = i < up, n = climbs ? i : i - up;
    return { climbs, path: climbs ? takeoff(n) : LANDING, at: (n + (climbs ? .3 : .6)) / (climbs ? up : shown - up) };
  });
}

/**
 * The three hours in a picture, seen from the south: the west is on the left. The light is that of the sun at that
 * hour, the wind blows as forecast, and in 12 seconds pass as many aircraft as the station should hear in the block.
 */
@Component({
  selector: 'app-forecast-scene',
  standalone: true,
  imports: [TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let s = sky(); @let c = cell();
    <svg viewBox="0 0 640 220" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
      <defs>
        <linearGradient id="fs-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" [style.stop-color]="s.top"/><stop offset="1" [style.stop-color]="s.low"/></linearGradient>
        <radialGradient id="fs-sun"><stop offset="0" stop-color="#fff6d8"/><stop offset=".35" stop-color="#ffe08a" stop-opacity=".9"/><stop offset="1" stop-color="#ffd166" stop-opacity="0"/></radialGradient>
      </defs>
      <rect width="640" height="220" fill="url(#fs-sky)"/>
      <g class="stars" [style.opacity]="s.night">@for (p of stars; track $index) { <circle [attr.cx]="p.x" [attr.cy]="p.y" [attr.r]="p.r" [style.animation-delay.s]="p.wait"/> }</g>
      @if (light(); as l) { <circle class="sun" r="34" fill="url(#fs-sun)" [attr.cx]="l.x" [attr.cy]="l.y"/> }
      <g class="hills"><path d="M0 178 Q90 140 190 168 T380 160 T560 164 T640 150 V220 H0Z"/><path d="M0 184 Q160 164 320 180 T640 172 V220 H0Z"/></g>
      @if (wind(); as w) {
        <g class="wind" [style.--to]="w.right ? '760px' : '-760px'" [style.--pace]="w.pace + 's'">
          @for (g of gusts; track $index) { <path [attr.d]="'M' + (w.right ? -120 : 640) + ' ' + g.y + ' q30 -7 60 0 t60 0'" [style.animation-delay.s]="-g.wait * w.pace" [style.opacity]="g.light"/> }
        </g>
      }
      <rect class="runway" x="196" y="176" width="248" height="7" rx="2"/><path class="dashes" d="M206 179.5 H434"/>
      <g [attr.transform]="west() ? 'translate(640 0) scale(-1 1)' : null">
        @for (p of planes(); track p.key) {
          <g class="plane" [style.offset-path]="p.way" [style.animation-delay.s]="-p.at * loop">
            <path d="M-13 0 q3 -4 9 -4 h11 q6 0 8 4 q-3 3 -8 3 h-16 z M-1 1 l-6 9 h4 l9 -9z M-10 -2 l-4 -8 h4 l6 7z"/>
          </g>
        }
      </g>
      <g [attr.transform]="'translate(' + stationX() + ' 176)'">
        @if (c?.passes) { @for (n of [0, 1, 2]; track n) { <circle class="ring" r="12" [attr.stroke]="colour()" [style.animation-delay.s]="n * .9"/> } }
        <path class="house" d="M-13 10 V-4 L0 -15 L13 -4 V10Z"/><rect x="-4" y="0" width="8" height="10" [attr.fill]="colour()"/>
      </g>
    </svg>
    <span class="side" aria-hidden="true">{{ 'West' | t }}</span><span class="side side--east" aria-hidden="true">{{ 'East' | t }}</span>
    <div class="rose" aria-hidden="true">
      <svg viewBox="-50 -50 100 100"><circle r="46"/><text y="-33">{{ 'N|north' | t }}</text>
        <g [style.transform]="'rotate(' + runway().bearing + 'deg)'"><rect class="strip" x="-4" y="-26" width="8" height="52" rx="2"/></g>
        @if (block()?.windKt) { <g class="arrow" [style.transform]="'rotate(' + turned() + 'deg)'"><path d="M0 -44 V24 M0 30 l-7 -13 h14z"/></g> }
      </svg>
      <span>{{ kmh() }}</span>
    </div>`,
  styles: `
    :host { position: relative; display: block; width: 100%; min-width: 0; max-width: 100%; overflow: hidden; border-radius: 14px; aspect-ratio: 640 / 230; min-height: 168px; background: #0b1424; }
    :host > svg { position: absolute; inset: 0; width: 100%; height: 100%; }
    stop { transition: stop-color 1.1s; }
    .stars { fill: #fff; transition: opacity 1.1s; } .stars circle { animation: twinkle 3.4s infinite alternate; }
    .sun { transition: cx 1.1s, cy 1.1s; }
    .hills path { fill: #23406b; opacity: .55; } .hills path + path { fill: #16305a; opacity: 1; }
    .runway { fill: #0c1730; } .dashes { stroke: #fff; stroke-width: 1.4; stroke-dasharray: 12 9; opacity: .8; }
    .wind path { fill: none; stroke: #fff; stroke-width: 1.8; stroke-linecap: round; animation: blow var(--pace) linear infinite; }
    .plane { offset-rotate: auto; animation: fly 12s linear infinite; }
    .plane path { fill: #fff; stroke: #16305a; stroke-width: .6; filter: drop-shadow(0 2px 2px rgba(0, 0, 0, .35)); }
    .house { fill: #fff; stroke: #16305a; stroke-width: 1.5; }
    .ring { fill: none; stroke-width: 3; transform-box: fill-box; transform-origin: center; animation: ring 2.7s ease-out infinite; }
    .side { position: absolute; bottom: 5px; left: 10px; color: #fff; font-size: .72rem; line-height: 1; } .side--east { left: auto; right: 10px; }
    .rose { position: absolute; top: 8px; right: 8px; display: grid; justify-items: center; padding: 5px 6px 4px; border-radius: 12px; color: #fff; background: rgba(8, 18, 46, .62); font-size: .72rem; font-variant-numeric: tabular-nums; }
    .rose svg { width: 58px; height: 58px; } .rose circle { fill: none; stroke: #fff; stroke-opacity: .45; stroke-width: 1.5; }
    .rose text { fill: #fff; font-size: 13px; text-anchor: middle; } .rose .strip { fill: #fff; opacity: .4; }
    .rose g { transition: transform .9s cubic-bezier(.3, 1.4, .5, 1); }
    .arrow path { fill: #8fd0ff; stroke: #8fd0ff; stroke-width: 3.5; stroke-linecap: round; }
    @keyframes fly { 0% { offset-distance: 0%; opacity: 0; } 5%, 93% { opacity: 1; } 100% { offset-distance: 100%; opacity: 0; } }
    @keyframes blow { to { transform: translateX(var(--to)); } }
    @keyframes ring { from { transform: scale(1); opacity: .95; } to { transform: scale(5.5); opacity: 0; } }
    @keyframes twinkle { to { opacity: .25; } }
    @media (prefers-reduced-motion: reduce) { .plane { animation-play-state: paused; } .wind path, .stars circle { animation: none; } .ring { animation: none; opacity: .5; transform: scale(1.8); } .rose g, stop, .sun { transition: none; } }`,
})
export class ForecastSceneComponent {
  @Input({ required: true, alias: 'date' }) set _date(v: string) { this.date.set(v); }
  readonly date = signal<string>('');
  @Input({ required: true, alias: 'block' }) set _block(v: ForecastBlock | null) { this.block.set(v); }
  readonly block = signal<ForecastBlock | null>(null);
  @Input({ required: true, alias: 'cell' }) set _cell(v: ForecastCell | null) { this.cell.set(v); }
  readonly cell = signal<ForecastCell | null>(null);
  @Input({ required: true, alias: 'hours' }) set _hours(v: number) { this.hours.set(v); }
  readonly hours = signal<number>(0);
  @Input({ required: true, alias: 'runway' }) set _runway(v: RunwayPlace) { this.runway.set(v); }
  readonly runway = signal<RunwayPlace>({ name: '', other: '', bearing: 0, lat: 0, lon: 0 });
  @Input({ required: true, alias: 'station' }) set _station(v: { lat: number; lon: number } | null) { this.station.set(v); }
  readonly station = signal<{ lat: number; lon: number } | null>(null);

  readonly loop  = LOOP_S;
  // Always the same ones: a scene that does not jump at each change.
  readonly stars = Array.from({ length: 34 }, (_, i) => ({ x: i * 97 % W, y: 8 + i * 53 % 120, r: .7 + i % 3 * .4, wait: i % 7 * .5 }));
  readonly gusts = Array.from({ length: 9 }, (_, i) => ({ y: 26 + i * 47 % 128, wait: i * .37 % 1, light: .25 + i % 3 * .16 }));

  /** The middle of the block. Local time is taken as one hour after UTC: near enough for the light. */
  private readonly sun = computed(() => {
    const r = this.runway(), utc = Date.parse(`${this.date()}T00:00:00Z`) / 1000 + ((this.block()?.hour ?? 12) + this.hours() / 2 - 1) * 3600;
    return sunAt(utc, r.lat, r.lon);
  });
  readonly sky   = computed(() => skyOf(this.sun().altitude));
  /** From the east on the right, through the south, to the west on the left: we look to the north, it is behind us, so this is only its height. */
  readonly light = computed(() => { const s = this.sun(); return s.altitude < -4 ? null : { x: W - Math.max(0, Math.min(1, (s.azimuth - 90) / 180)) * W, y: 168 - Math.min(s.altitude, 60) * 2.6 }; });

  readonly wind    = computed(() => gustsOf(this.block()));
  readonly turned = computed(() => this.block()?.windFromDeg ?? 0);
  readonly kmh    = computed(() => { const kt = this.block()?.windKt; return kt === null || kt === undefined ? '–' : `${Math.round(kt * 1.852)} km/h`; });

  readonly west    = computed(() => towardsWest(this.block(), this.runway()));
  readonly planes  = computed(() => planesOf(this.cell(), this.block()).map((p, i, all) => ({ ...p, way: `path('${p.path}')`, key: `${this.date()}/${this.block()?.hour}/${all.length}/${i}` })));

  readonly colour   = computed(() => { const l = this.cell()?.level; return l ? LEVEL_COLOURS[l] : '#94a3b8'; });
  /** On its side of the airport. */
  readonly stationX = computed(() => {
    const s = this.station(), r = this.runway(), km = s ? (s.lon - r.lon) * 111.2 * Math.cos(r.lat * Math.PI / 180) : 0;
    return Math.max(34, Math.min(W - 130, W / 2 + (km < 0 ? -1 : 1) * (150 + Math.min(12, Math.abs(km)) * 11)));
  });
}

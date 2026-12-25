import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, output, signal } from '@angular/core';
import { airportClock, airportTime } from '../../services/airport-time';
import { DIAL_BIN_S, NoiseSeries, Window, dialBins, endOf } from '../../services/noise-series';
import { tenth, TextPipe } from '../../../../core/i18n/i18n';

const CENTRE = 112, INNER = 48, OUTER = 92, LOWEST = 30, HIGHEST = 90;
const DAY_S = 86_400;

/** Lden counts each of these hours its own way. */
const PERIODS = [{ name: 'day', from: 7, to: 19 }, { name: 'evening', from: 19, to: 23 }, { name: 'night', from: 23, to: 31 }];

/** Point of the dial at this time of day (s): midnight at the top, clockwise. */
const at = (second: number, radius: number): string => {
  const a = second / DAY_S * 2 * Math.PI;
  return `${(CENTRE + radius * Math.sin(a)).toFixed(1)},${(CENTRE - radius * Math.cos(a)).toFixed(1)}`;
};
const ring = (from: number, to: number, inner: number, outer: number): string => {
  const large = to - from > DAY_S / 2 ? 1 : 0;
  return `M${at(from, inner)}L${at(from, outer)}A${outer},${outer} 0 ${large} 1 ${at(to, outer)}L${at(to, inner)}A${inner},${inner} 0 ${large} 0 ${at(from, inner)}Z`;
};

/** The day as a clock: one ray for every five minutes with aircraft, longer when louder. */
@Component({
  selector: 'app-noise-dial',
  standalone: true,
  imports: [TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg viewBox="0 0 224 224" role="img" [attr.aria-label]="'Loudest level of every five minutes around a 24 hour clock. The graph below gives the same values.' | t"
         [class.is-over]="over()" (pointermove)="over.set(find($event))" (pointerleave)="over.set(null)" (click)="open($event)">
      <defs>
        <radialGradient id="nd-ray" gradientUnits="userSpaceOnUse" cx="112" cy="112" r="92">
          <stop offset="0.52" style="stop-color: var(--np-low)"/><stop offset="0.78" style="stop-color: var(--np-data)"/><stop offset="1" style="stop-color: var(--np-high)"/>
        </radialGradient>
      </defs>
      @for (p of periods; track p.name) { <path [attr.d]="p.path" [attr.class]="'nd__' + p.name"/> }
      <circle cx="112" cy="112" [attr.r]="radius(50)" class="nd__grid"/><circle cx="112" cy="112" [attr.r]="radius(70)" class="nd__grid"/>
      <path [attr.d]="unknown()" class="nd__unknown"/>
      <path [attr.d]="rays()" class="nd__rays"/>
      @if (shown(); as path) { <path [attr.d]="path" class="nd__shown"/> }
      @if (hand(); as d) { <path [attr.d]="d" class="nd__hand"/> }
      @if (over(); as bin) { <path [attr.d]="ray(bin.second, 92)" class="nd__over"/> }
      @for (h of hours; track h.label) { <text [attr.x]="h.x" [attr.y]="h.y" text-anchor="middle">{{ h.label }}</text> }
    </svg>
    <div class="nd__centre">
      @if (over(); as bin) { <small>{{ time(bin.from) }}</small><b>{{ tenth(bin.dB!) }}</b><small>dB(A)</small> }
      @else { <ng-content/> }
    </div>
  `,
  styles: [`
    :host { display: block; position: relative; }
    svg { display: block; width: 100%; &.is-over { cursor: pointer; } }
    text { font-size: 9px; font-weight: 600; fill: var(--np-soft); }
    .nd__day { fill: var(--np-day); } .nd__evening { fill: var(--np-evening); } .nd__night { fill: var(--np-night); }
    .nd__grid { fill: none; stroke: var(--np-edge); stroke-width: 0.6; stroke-dasharray: 1.5 3; }
    .nd__unknown { fill: none; stroke: var(--np-base); stroke-width: 2; stroke-dasharray: 1 2; }
    .nd__rays { stroke: url(#nd-ray); stroke-width: 1.5; stroke-linecap: round; transform-origin: 112px 112px; animation: nd-open 0.8s cubic-bezier(.2, .8, .2, 1) both; }
    .nd__shown { fill: var(--np-link); }
    .nd__hand { stroke: var(--np-moment); stroke-width: 2; stroke-linecap: round; filter: drop-shadow(0 0 3px var(--np-moment)); }
    .nd__over { stroke: var(--np-strong); stroke-width: 2.5; stroke-linecap: round; }
    .nd__centre { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; pointer-events: none;
      ::ng-deep { small { font-size: 0.66rem; color: var(--np-soft); } b { font-size: 1.75rem; line-height: 1.1; font-weight: 800; color: var(--np-strong); font-variant-numeric: tabular-nums; } } }
    @keyframes nd-open { from { transform: scale(0.55) rotate(-25deg); opacity: 0; } }
    @media (prefers-reduced-motion: reduce) { .nd__rays { animation: none; } }
  `],
})
export class NoiseDialComponent {
  readonly tenth = tenth;
  readonly series   = input.required<NoiseSeries>();
  readonly timezone = input('UTC');
  readonly view     = input.required<Window>();
  readonly moment   = input<number | null>(null);
  /** Part of the day the user wants to see. */
  readonly pick     = output<Window>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly periods = PERIODS.map(p => ({ name: p.name, path: ring(p.from * 3600, p.to * 3600, INNER, OUTER) }));
  /** Where the periods start, and noon. */
  readonly hours = [7, 12, 19, 23].map(h => { const [x, y] = at(h * 3600, 102).split(',').map(Number); return { label: `${h} h`, x, y: y + 3 }; });

  private readonly bins = computed(() => dialBins(this.series(), utc => this.second(utc)));
  readonly rays    = computed(() => this.bins().filter(b => b.dB !== null).map(b => this.ray(b.second, this.radius(b.dB!))).join(''));
  readonly unknown = computed(() => this.bins().filter(b => !b.known).map(b => `M${at(b.second, INNER)}A${INNER},${INNER} 0 0 1 ${at(b.second + DIAL_BIN_S, INNER)}`).join(''));
  readonly hand    = computed(() => { const m = this.moment(); return m === null ? null : this.ray(this.second(m), OUTER + 3); });
  /** Part shown by the graph; nothing when it shows everything. */
  readonly shown   = computed(() => {
    const w = this.view(), s = this.series();
    if (w.from <= s.from && w.to >= endOf(s)) return null;
    const from = this.second(w.from);
    return ring(from, from + Math.min(DAY_S - 1, Math.max(900, w.to - w.from)), OUTER + 1.5, OUTER + 4.5);
  });
  readonly over = signal<{ from: number; second: number; dB: number | null } | null>(null);

  radius(dB: number): number { return INNER + (OUTER - INNER) * Math.min(1, Math.max(0.04, (dB - LOWEST) / (HIGHEST - LOWEST))); }
  ray(second: number, to: number): string { return `M${at(second + DIAL_BIN_S / 2, INNER)}L${at(second + DIAL_BIN_S / 2, to)}`; }
  time(utc: number): string { return `${airportTime(utc, this.timezone())} – ${airportTime(utc + DIAL_BIN_S, this.timezone())}`; }

  /** The ray nearest to the pointer, up to ten minutes away. */
  find(e: MouseEvent): { from: number; second: number; dB: number | null } | null {
    const box = this.host.nativeElement.getBoundingClientRect(), scale = box.width / (2 * CENTRE);
    const [x, y] = [(e.clientX - box.left) / scale - CENTRE, (e.clientY - box.top) / scale - CENTRE];
    if (Math.hypot(x, y) < INNER - 6 || Math.hypot(x, y) > OUTER + 8) return null;
    const second = (Math.atan2(x, -y) / (2 * Math.PI) * DAY_S + DAY_S) % DAY_S;
    const away = (b: { second: number }) => { const d = Math.abs(b.second + DIAL_BIN_S / 2 - second); return Math.min(d, DAY_S - d); };
    const near = this.bins().filter(b => b.dB !== null && away(b) <= 600);
    return near.length ? near.reduce((a, b) => away(b) < away(a) ? b : a) : null;
  }

  open(e: MouseEvent): void {
    const bin = this.find(e);
    if (bin) this.pick.emit({ from: bin.from - 60, to: bin.from + DIAL_BIN_S + 60 });
  }

  private second(utc: number): number {
    const [h, m, s] = airportClock(utc, this.timezone()).split(':').map(Number);
    return h * 3600 + m * 60 + s;
  }
}

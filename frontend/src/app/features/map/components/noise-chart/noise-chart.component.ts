import { ChangeDetectionStrategy, Component, AfterViewInit, ElementRef, OnDestroy, computed, effect, inject, input, model, signal, untracked } from '@angular/core';
import { NoisePass } from '../../../../core/models/geo-json.models';
import { airportClock, airportTime } from '../../services/airport-time';
import { NoiseSeries, Window, endOf, inside, stairs, ticks, unknown } from '../../services/noise-series';
import { tenth, TextPipe, tr } from '../../../../core/i18n/i18n';

const LEFT = 30, RIGHT = 8, TOP = 16, HEIGHT = 128, BOTTOM = 18;
/** Same scale for every station, wider only when a level needs it. */
const LOWEST = 30, HIGHEST = 90;

/** Level of a station against time, in steps. Wheel, drag, buttons or keys to zoom. */
@Component({
  selector: 'app-noise-chart',
  standalone: true,
  imports: [TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="nc__bar">
      <span class="nc__caption">{{ caption() }}</span>
      <div class="nc__buttons" role="group" [attr.aria-label]="'Zoom of the graph' | t">
        <button type="button" (click)="move(-0.5)" [disabled]="whole()" [attr.aria-label]="'Earlier' | t" [title]="'Earlier' | t">‹</button>
        <button type="button" (click)="move(0.5)" [disabled]="whole()" [attr.aria-label]="'Later' | t" [title]="'Later' | t">›</button>
        <button type="button" (click)="zoom(2)" [disabled]="whole()" [attr.aria-label]="'Zoom out' | t" [title]="'Zoom out' | t">−</button>
        <button type="button" (click)="zoom(0.5)" [attr.aria-label]="'Zoom in' | t" [title]="'Zoom in' | t">+</button>
        <button type="button" (click)="showAll()" [disabled]="whole()" [title]="'Show the whole period' | t">{{ 'All' | t }}</button>
      </div>
    </div>

    <div class="nc__plot">
      <svg [attr.height]="height" width="100%" tabindex="0" role="img"
           [attr.aria-label]="'Aircraft noise against time, in dB(A). Arrow keys read a value, plus and minus zoom, 0 shows everything.' | t"
           (pointerdown)="onDown($event)" (pointermove)="onMove($event)" (pointerup)="onUp()" (pointercancel)="selection.set(null)"
           (pointerleave)="pointed.set(null)" (dblclick)="showAll()" (keydown)="onKey($event)" (blur)="pointed.set(null)">
        <defs>
          <pattern id="nc-unknown" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" style="fill: var(--np-card)"/><line x1="0" y1="0" x2="0" y2="6" style="stroke: var(--np-edge)" stroke-width="2"/>
          </pattern>
          <linearGradient id="nc-level" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" [attr.y2]="plotHeight">
            <stop offset="0" style="stop-color: var(--np-high)"/><stop offset="0.45" style="stop-color: var(--np-data)"/><stop offset="1" style="stop-color: var(--np-low)"/>
          </linearGradient>
        </defs>
        <g [attr.transform]="'translate(' + left + ',' + top + ')'">
          @for (dB of levels(); track dB) {
            <line x1="0" [attr.x2]="width()" [attr.y1]="y(dB)" [attr.y2]="y(dB)" class="nc__grid"/>
            <text x="-6" [attr.y]="y(dB) + 3" text-anchor="end">{{ dB }}</text>
          }
          @for (g of gaps(); track g.x) { <rect [attr.x]="g.x" y="0" [attr.width]="g.width" [attr.height]="plotHeight" fill="url(#nc-unknown)"/> }
          <line x1="0" [attr.x2]="width()" [attr.y1]="y(70)" [attr.y2]="y(70)" class="nc__seventy"/>
          <g class="nc__curve">
            <path [attr.d]="area()" class="nc__area" [class.nc__area--dense]="view().to - view().from > 4 * width() * series().stepS"/>
            <path [attr.d]="line()" class="nc__line"/>
          </g>
          @if (peak(); as p) { <text [attr.x]="p.x" [attr.y]="p.y" text-anchor="middle" class="nc__peak">{{ p.label }}</text> }
          <line x1="0" [attr.x2]="width()" [attr.y1]="plotHeight" [attr.y2]="plotHeight" class="nc__base"/>
          @for (t of times(); track t.x) {
            <line [attr.x1]="t.x" [attr.x2]="t.x" [attr.y1]="plotHeight" [attr.y2]="plotHeight + 4" class="nc__base"/>
            <text [attr.x]="t.x" [attr.y]="plotHeight + 15" text-anchor="middle">{{ t.label }}</text>
          }
          @if (momentX(); as x) { <line [attr.x1]="x" [attr.x2]="x" y1="0" [attr.y2]="plotHeight" class="nc__moment"/> }
          @if (band(); as b) { <rect [attr.x]="b.x" y="0" [attr.width]="b.width" [attr.height]="plotHeight" class="nc__band"/> }
          @if (readout(); as r) {
            <line [attr.x1]="r.x" [attr.x2]="r.x" y1="0" [attr.y2]="plotHeight" class="nc__cross"/>
            @if (r.y !== null) { <circle [attr.cx]="r.x" [attr.cy]="r.y" r="4" class="nc__dot"/> }
          }
        </g>
      </svg>
      @if (readout(); as r) {
        <div class="nc__tip" [style.left.px]="r.left" role="status"><b>{{ r.level }}</b> {{ r.time }}@if (r.heard) {<br>{{ r.heard }}}</div>
      }
    </div>
  `,
  styles: [`
    :host { display: block; }
    .nc__bar { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; margin-bottom: 0.3rem; }
    .nc__caption { font-size: 0.7rem; color: var(--np-mid); }
    .nc__buttons { display: flex; gap: 3px;
      button { min-width: 28px; height: 26px; padding: 0 0.4rem; font: 600 0.78rem/1 inherit; color: var(--np-btn-ink); background: var(--np-btn);
               border: 1px solid var(--np-edge); border-radius: 6px; cursor: pointer;
        &:hover:enabled { background: var(--np-on); border-color: var(--np-link); }
        &:disabled { color: var(--np-base); cursor: default; }
        &:focus-visible { outline: 2px solid var(--np-link); outline-offset: 1px; } } }
    .nc__plot { position: relative; }
    svg { display: block; cursor: crosshair; touch-action: pan-y; user-select: none; border-radius: 6px; outline: none;
      &:focus-visible { outline: 2px solid var(--np-link); } }
    text { font-size: 10px; fill: var(--np-soft); font-variant-numeric: tabular-nums; }
    .nc__peak { font-weight: 700; fill: var(--np-strong); paint-order: stroke; stroke: var(--np-bg); stroke-width: 3px; }
    .nc__grid { stroke: var(--np-line); stroke-width: 1; }
    /* The threshold of N70. */
    .nc__seventy { stroke: var(--np-base); stroke-width: 1; stroke-dasharray: 4 4; }
    .nc__base { stroke: var(--np-base); stroke-width: 1; }
    .nc__curve { animation: nc-draw 0.9s ease-out both; }
    @keyframes nc-draw { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); } }
    @media (prefers-reduced-motion: reduce) { .nc__curve { animation: none; } }
    .nc__area { fill: url(#nc-level); fill-opacity: 0.3; }
    /* Passes a few pixels wide: read as bars. */
    .nc__area--dense { fill-opacity: 0.6; }
    .nc__line { fill: none; stroke: url(#nc-level); stroke-width: 1.5; stroke-linejoin: round; }
    .nc__moment { stroke: var(--np-moment); stroke-width: 1.5; }
    .nc__cross { stroke: var(--np-ink); stroke-width: 1; }
    .nc__dot { fill: var(--np-data); stroke: var(--np-bg); stroke-width: 2; }
    .nc__band { fill: var(--np-link); fill-opacity: 0.15; stroke: var(--np-link); stroke-opacity: 0.6; }
    .nc__tip { position: absolute; top: 2px; transform: translateX(-50%); padding: 3px 7px; font-size: 0.68rem; line-height: 1.35; text-align: center;
               width: max-content; max-width: 150px; color: var(--np-ink); background: var(--np-tip); border: 1px solid var(--np-edge); border-radius: 6px; pointer-events: none;
      b { color: var(--np-strong); } }
  `],
})
export class NoiseChartComponent implements AfterViewInit, OnDestroy {
  readonly series   = input.required<NoiseSeries>();
  readonly timezone = input('UTC');
  readonly passes   = input<readonly NoisePass[]>([]);
  /** Moment of the replay (Unix seconds). */
  readonly moment   = input<number | null>(null);
  /** Part shown. */
  readonly view     = model.required<Window>();

  readonly left = LEFT; readonly top = TOP; readonly plotHeight = HEIGHT; readonly height = TOP + HEIGHT + BOTTOM;

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private svg!: SVGSVGElement;
  readonly total = signal(320);
  readonly width = computed(() => Math.max(50, this.total() - LEFT - RIGHT));

  readonly scale = computed(() => {
    let [low, high] = [LOWEST, HIGHEST];
    for (const dB of this.series().max) {
      if (dB < low)  low  = Math.floor(dB / 10) * 10;
      if (dB > high) high = Math.ceil(dB / 10) * 10;
    }
    return { low: Math.max(0, low), high };
  });
  readonly levels = computed(() => {
    const { low, high } = this.scale(), step = high - low > 70 ? 20 : 10;
    return Array.from({ length: Math.floor((high - low) / step) + 1 }, (_, i) => low + i * step);
  });
  private readonly parts = computed(() => stairs(this.series(), this.view(), this.width()));
  /** One line and one surface, whatever the number of passes. */
  readonly line = computed(() => this.parts().map(p => 'M' + p.map(c => `${c.x.toFixed(1)},${this.y(c.dB).toFixed(1)}`).join('L')).join(''));
  readonly area = computed(() => this.parts().map(p => `M${p[0].x.toFixed(1)},${HEIGHT}L`
    + p.map(c => `${c.x.toFixed(1)},${this.y(c.dB).toFixed(1)}`).join('L') + `L${p[p.length - 1].x.toFixed(1)},${HEIGHT}Z`).join(''));
  readonly gaps = computed(() => unknown(this.series(), this.view()).map(g => ({ x: this.x(g.from), width: this.x(g.to) - this.x(g.from) })));
  readonly times = computed(() => {
    const w = this.view(), [h, m, s] = airportClock(w.from, this.timezone()).split(':').map(Number);
    const offset = h * 3600 + m * 60 + s - Math.floor(w.from);
    const found  = ticks(w, this.width(), offset), fine = found.length > 1 && found[1] - found[0] < 60;
    return found.map(t => ({ x: this.x(t), label: fine ? airportClock(t, this.timezone()) : airportTime(t, this.timezone()) }))
      .filter(t => t.x > 8 && t.x < this.width() - 12);
  });
  readonly momentX = computed(() => {
    const at = this.moment(), w = this.view();
    return at === null || at < w.from || at > w.to ? null : this.x(at);
  });
  readonly whole = computed(() => { const s = this.series(), w = this.view(); return w.from <= s.from && w.to >= endOf(s); });
  readonly caption = computed(() => {
    const s = this.series(), w = this.view(), perPixel = (w.to - w.from) / this.width();
    const step = Math.max(s.stepS, Math.ceil(perPixel / s.stepS) * s.stepS);
    return step === 1 ? tr('Level of each second') : tr('Loudest second of every {0}', step < 60 ? step + ' s' : (step / 60).toFixed(1).replace('.0', '') + ' min');
  });

  /** The loudest moment of the part shown, named in the graph. */
  readonly peak = computed(() => {
    const top = this.parts().flat().reduce<{ x: number; dB: number } | null>((a, c) => a && a.dB >= c.dB ? a : c, null);
    return top && { x: Math.min(this.width() - 24, Math.max(24, top.x)), y: this.y(top.dB) - 5, label: `max ${tenth(top.dB)}` };
  });

  /** Time under the pointer, or chosen with the keys. */
  readonly pointed = signal<number | null>(null);
  readonly readout = computed(() => {
    const at = this.pointed(), s = this.series(), w = this.view();
    if (at === null || at < w.from || at >= w.to) return null;
    // The loudest step under this pixel: the one that is drawn.
    const half = Math.max(0, (w.to - w.from) / this.width() / 2);
    const [a, b] = [at - half, at + half].map(t => Math.min(s.max.length - 1, Math.max(0, Math.floor((t - s.from) / s.stepS))));
    let i = a;
    for (let n = a; n <= b; n++) if (s.max[n] > (Number.isNaN(s.max[i]) ? -1 : s.max[i])) i = n;
    const utc = s.from + i * s.stepS, dB = s.max[i], x = this.x(utc + s.stepS / 2);
    const heard = Number.isNaN(dB) ? [] : this.passes()
      .filter(p => { const start = Date.parse(p.startUtc) / 1000; return start <= utc && start + p.durationSeconds > utc; })
      .map(p => p.callsign?.trim() || p.icao24.toUpperCase());
    return {
      x, y: Number.isNaN(dB) ? null : this.y(dB), time: airportClock(utc, this.timezone()),
      level: s.seconds[i] === 0 ? tr('No data') : Number.isNaN(dB) ? tr('No aircraft heard') : `${tenth(dB)} dB(A)`,
      heard: heard.join(', '), left: Math.min(this.total() - 75, Math.max(75, LEFT + x)),
    };
  });

  /** While dragging: the part that will be shown. */
  readonly selection = signal<{ from: number; to: number } | null>(null);
  readonly band = computed(() => {
    const s = this.selection();
    return s && { x: Math.min(s.from, s.to), width: Math.abs(s.to - s.from) };
  });

  private readonly resized = new ResizeObserver(([e]) => { if (e.contentRect.width > 0) this.total.set(e.contentRect.width); });

  constructor() {
    effect(() => { this.series(); untracked(() => this.pointed.set(null)); });
  }

  ngAfterViewInit(): void {
    this.svg = this.host.nativeElement.querySelector('svg')!;
    this.resized.observe(this.host.nativeElement);
    // Angular's own listener is passive in some browsers: the page would scroll.
    this.svg.addEventListener('wheel', this.onWheel, { passive: false });
  }

  ngOnDestroy(): void {
    this.resized.disconnect();
    this.svg.removeEventListener('wheel', this.onWheel);
  }

  y(dB: number): number { const { low, high } = this.scale(); return HEIGHT * (high - Math.min(high, Math.max(low, dB))) / (high - low); }
  private x(utc: number): number { const w = this.view(); return Math.min(this.width(), Math.max(0, (utc - w.from) / (w.to - w.from) * this.width())); }
  private timeAt(x: number): number { const w = this.view(); return w.from + Math.min(1, Math.max(0, x / this.width())) * (w.to - w.from); }
  private plotX(e: MouseEvent): number {
    return Math.min(this.width(), Math.max(0, e.clientX - this.svg.getBoundingClientRect().left - LEFT));
  }

  /** Zooms around a moment, the middle by default. Below 1, closer. */
  zoom(factor: number, around?: number): void {
    const w = this.view(), at = around ?? (w.from + w.to) / 2;
    const s = this.series(), length = Math.max(30 * s.stepS, (w.to - w.from) * factor), share = (at - w.from) / (w.to - w.from);
    const from = at - share * length;
    this.view.set(inside(s, from, from + length));
  }

  move(share: number): void {
    const w = this.view(), by = (w.to - w.from) * share;
    this.view.set(inside(this.series(), w.from + by, w.to + by));
  }

  showAll(): void { this.view.set({ from: this.series().from, to: endOf(this.series()) }); }

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    e.stopPropagation();                       // not the map
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) this.move(Math.sign(e.deltaX) * 0.1);
    else this.zoom(e.deltaY > 0 ? 1.4 : 1 / 1.4, this.timeAt(this.plotX(e)));
  };

  onDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    this.svg.setPointerCapture(e.pointerId);
    this.selection.set({ from: this.plotX(e), to: this.plotX(e) });
  }

  onMove(e: PointerEvent): void {
    const x = this.plotX(e), s = this.selection();
    this.pointed.set(this.timeAt(x));
    if (s) this.selection.set({ from: s.from, to: x });
  }

  onUp(): void {
    const band = this.band();
    this.selection.set(null);
    if (band && band.width >= 6) this.view.set(inside(this.series(), this.timeAt(band.x), this.timeAt(band.x + band.width)));
  }

  onKey(e: KeyboardEvent): void {
    const w = this.view(), step = Math.max(this.series().stepS, (w.to - w.from) / this.width());
    const actions: Record<string, () => void> = {
      '+': () => this.zoom(0.5, this.pointed() ?? undefined), '=': () => this.zoom(0.5, this.pointed() ?? undefined), '-': () => this.zoom(2), '0': () => this.showAll(),
      ArrowLeft:  () => e.shiftKey ? this.move(-0.25) : this.pointed.set(Math.max(w.from, (this.pointed() ?? (w.from + w.to) / 2) - step)),
      ArrowRight: () => e.shiftKey ? this.move(0.25)  : this.pointed.set(Math.min(w.to - 0.001, (this.pointed() ?? (w.from + w.to) / 2) + step)),
    };
    const action = actions[e.key];
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    action();
  }
}

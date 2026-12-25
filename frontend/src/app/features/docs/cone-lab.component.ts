import { ChangeDetectionStrategy, Component, ElementRef, Input, ViewChild, computed, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { DEFAULT_CONE } from '../map/components/listening-cone/listening-cone';
import { NOISE_COLOURS, noiseCategory } from '../map/services/noise-level';
import { DocsText } from './docs-text';
import { Flight, SOUND_MS, levelAt } from './sound';

/** Picture: 6.4 km each side of the station and 3 km up, both at the same scale. */
const SCALE = 50, MID = 320, GROUND = 158, WIDE = 6000, TALL = 2700;

/** An aircraft to move over a station: its level, the delay of its sound, and whether the station counts it. */
@Component({
  selector: 'app-docs-cone',
  standalone: true,
  imports: [DecimalPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg #sky viewBox="0 0 640 180" role="img" [attr.aria-label]="docs.lab.drawing" (pointerdown)="grab($event)" (pointermove)="move($event)" (pointerup)="held = false" (pointercancel)="held = false">
      <defs><clipPath id="docs-sky"><path d="M0 0h640v158H0z"/></clipPath></defs>
      <g clip-path="url(#docs-sky)"><path class="cone" [attr.d]="cone"/>
        @for (r of [1, 2, 3, 4, 5]; track r) { <circle class="ring" cx="320" cy="158" [attr.r]="r * 50"/> }</g>
      @for (r of [1, 2, 3, 4, 5]; track r) { <text class="km" [attr.x]="320 + r * 50" y="173">{{ r }}{{ r === 5 ? ' km' : '' }}</text> }
      <path class="ground" d="M0 158h640"/>
      <path class="ray" [class.off]="!!why()" [attr.d]="'M' + x() + ' ' + y() + 'L320 158'" [attr.stroke]="colour()"/>
      <circle cx="320" cy="158" r="6" [attr.fill]="colour()"/>
      <g class="plane" [attr.transform]="'translate(' + x() + ' ' + y() + ')'"><circle r="17" [attr.fill]="colour()"/><path d="M10 1c0-2-4-2-6-2L-2-9h-3l3 8h-5l-2-3h-2l1 5-1 5h2l2-3h5l-3 8h3L4 3c2 0 6 0 6-2z"/></g>
    </svg>
    <div class="set">
      <label>{{ docs.lab.height }} <output>{{ height() | number }} m</output><input type="range" min="50" [max]="tall" step="50" [value]="height()" (input)="height.set(+$any($event.target).value)"></label>
      <label>{{ docs.lab.side }} <output>{{ abs(side()) | number }} m</output><input type="range" [min]="-wide" [max]="wide" step="100" [value]="side()" (input)="side.set(+$any($event.target).value)"></label>
      <div class="which">@for (f of flights; track f) { <button type="button" [attr.aria-pressed]="flight() === f" (click)="flight.set(f)">{{ docs.lab[f] }}</button> }</div>
    </div>
    <div class="said" aria-live="polite">
      <strong [class.off]="!!why()">{{ level() | number:'1.0-0' }} dB(A)</strong>
      <span><b>{{ why() ? docs.lab.outside : docs.lab.heard }}</b>@if (why(); as w) { <br>{{ docs.lab[w] }} }</span>
      <dl><dt>{{ docs.lab.distance }}</dt><dd>{{ away() / 1000 | number:'1.1-1' }} km</dd><dt>{{ docs.lab.delay }}</dt><dd>{{ away() / sound | number:'1.1-1' }} s</dd></dl>
    </div>
    <small>{{ docs.example }}</small>`,
  styles: `
    svg { display: block; width: 100%; border-radius: 10px; background: var(--d-sky); touch-action: pan-y; cursor: grab; } svg:active { cursor: grabbing; }
    .cone { fill: var(--d-accent); fill-opacity: .2; stroke: var(--d-accent); stroke-width: 1.5; } .ring { fill: none; stroke: var(--d-line); stroke-dasharray: 2 5; } .ground { stroke: var(--d-soft); stroke-width: 2; }
    .km { fill: var(--d-soft); font-size: 11px; text-anchor: middle; }
    .ray { stroke-width: 2.5; stroke-dasharray: 5 6; animation: go .6s linear infinite; } .ray.off { stroke-width: 1; animation: none; } .plane path { fill: #fff; } .plane circle { transition: fill .2s; }
    @keyframes go { to { stroke-dashoffset: -11; } }
    .set { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: .6rem 1.4rem; align-items: end; margin-top: 1rem; }
    .which { display: flex; border: 1px solid var(--d-line); border-radius: 9px; overflow: hidden; } .which button { flex: 1; min-height: 38px; border: 0; background: none; color: var(--d-ink); font: inherit; cursor: pointer; }
    .which button[aria-pressed='true'] { background: var(--d-accent); color: var(--d-on); font-weight: 600; } .which button:focus-visible { outline: 2px solid var(--d-accent); outline-offset: -4px; }
    .said { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem 1.6rem; min-height: 5rem; margin-top: .8rem; } strong { min-width: 7.2em; font-size: 1.6rem; font-variant-numeric: tabular-nums; } strong.off { color: var(--d-soft); text-decoration: line-through; }
    .said span { flex: 1 1 200px; } dl { display: grid; grid-template-columns: auto auto; gap: 0 .8rem; margin: 0; font-size: .9rem; } dt { color: var(--d-soft); } dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; }
    @media (prefers-reduced-motion: reduce) { .ray { animation: none; } }`,
})
export class ConeLabComponent {
  @Input({ required: true }) docs!: DocsText;
  @ViewChild('sky') private sky!: ElementRef<SVGSVGElement>;
  readonly tall = TALL; readonly wide = WIDE; readonly sound = SOUND_MS; readonly abs = Math.abs;
  readonly flights: Flight[] = ['departure', 'arrival'];
  readonly flight = signal<Flight>('departure');
  readonly height = signal(900);
  readonly side   = signal(-1800);
  held = false;

  readonly away   = computed(() => Math.hypot(this.height(), this.side()));
  readonly level  = computed(() => levelAt(this.away(), this.flight()));
  readonly why    = computed<'far' | 'angle' | null>(() => this.away() > DEFAULT_CONE.lengthKm * 1000 ? 'far'
    : Math.atan2(Math.abs(this.side()), this.height()) * 180 / Math.PI > DEFAULT_CONE.halfAngleDeg ? 'angle' : null);
  readonly colour = computed(() => this.why() ? '#64748b' : NOISE_COLOURS[noiseCategory(this.level())]);
  readonly x = computed(() => MID + this.side() / 1000 * SCALE);
  readonly y = computed(() => GROUND - this.height() / 1000 * SCALE);

  readonly cone = (() => {
    const r = DEFAULT_CONE.lengthKm * SCALE, a = DEFAULT_CONE.halfAngleDeg * Math.PI / 180, x = r * Math.sin(a), y = GROUND - r * Math.cos(a);
    return `M${MID} ${GROUND}L${MID - x} ${y}A${r} ${r} 0 0 1 ${MID + x} ${y}Z`;
  })();

  grab(e: PointerEvent): void { this.held = true; (e.currentTarget as Element).setPointerCapture?.(e.pointerId); this.move(e); }
  move(e: PointerEvent): void {
    if (!this.held) return;
    const box = this.sky.nativeElement.getBoundingClientRect(), unit = 640 / box.width;
    const near = (v: number, step: number, low: number, high: number) => Math.max(low, Math.min(high, Math.round(v / step) * step));
    this.side.set(near(((e.clientX - box.left) * unit - MID) / SCALE * 1000, 100, -WIDE, WIDE));
    this.height.set(near((GROUND - (e.clientY - box.top) * unit) / SCALE * 1000, 50, 50, TALL));
  }
}

import { ChangeDetectionStrategy, Component, Input, computed, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { DocsText } from './docs-text';
import { ldenOf } from './sound';
import { fill } from './sum.component';

/** Sound energy of each pass of the example (SEL). */
const SEL = 85;
type Period = 'day' | 'evening' | 'night';
const PERIODS: { id: Period; from: number; hours: number; most: number }[] = [
  { id: 'day', from: 7, hours: 12, most: 100 }, { id: 'evening', from: 19, hours: 4, most: 40 }, { id: 'night', from: 23, hours: 8, most: 40 },
];
const turn = (hour: number) => hour / 24 * 2 * Math.PI - Math.PI / 2;
const spot = (hour: number, r: number) => `${(150 + r * Math.cos(turn(hour))).toFixed(1)} ${(150 + r * Math.sin(turn(hour))).toFixed(1)}`;

/** A day to fill with flights: the marks grow with what each one weighs in the Lden. */
@Component({
  selector: 'app-docs-day',
  standalone: true,
  imports: [DecimalPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="both">
      <svg viewBox="0 0 300 300" role="img" [attr.aria-label]="docs.day.dial">
        @for (p of periods; track p.id) { <path [class]="'arc ' + p.id" [attr.d]="arc(p.from, p.hours)"/> }
        @for (m of marks(); track m.id) { <path [class]="'mark ' + m.period" [attr.d]="m.path"/> }
        @for (h of [0, 7, 12, 19, 23]; track h) { <text class="hour" [attr.x]="hourAt(h).x" [attr.y]="hourAt(h).y">{{ h }}</text> }
        <text class="big" x="150" y="152">{{ lden() === null ? '–' : (lden() | number:'1.0-0') }}</text><text class="unit" x="150" y="176">Lden, dB(A)</text>
      </svg>
      <div class="set">
        @for (p of periods; track p.id) {
          <label><i [class]="p.id" aria-hidden="true"></i>{{ docs.day[p.id] }} <output>{{ flights()[p.id] }}</output>
            <input type="range" min="0" [max]="p.most" [value]="flights()[p.id]" (input)="set(p.id, +$any($event.target).value)"></label>
        }
        <p aria-live="polite"><b>{{ docs.day.result }} {{ lden() === null ? docs.day.none : (lden() | number:'1.0-1') + ' dB(A)' }}</b><br>{{ said() }}</p>
      </div>
    </div>
    <small>{{ docs.day.example }}</small>`,
  styles: `
    .both { display: grid; grid-template-columns: minmax(200px, 300px) minmax(220px, 1fr); gap: 1.6rem; align-items: center; } @media (max-width: 620px) { .both { grid-template-columns: 1fr; justify-items: center; } .set { width: 100%; } }
    svg { width: 100%; } .arc { fill: none; stroke-width: 7; } .mark { stroke-width: 1.8; stroke-linecap: round; }
    .day { --c: var(--d-day); } .evening { --c: var(--d-evening); } .night { --c: var(--d-night); } .arc, .mark { stroke: var(--c); } i { display: inline-block; width: 12px; height: 12px; margin-right: .5rem; border-radius: 3px; background: var(--c); }
    .mark { animation: grow .35s cubic-bezier(.2, .9, .3, 1.4); transform-origin: 150px 150px; } @keyframes grow { from { transform: scale(.75); opacity: 0; } }
    text { text-anchor: middle; dominant-baseline: middle; fill: var(--d-soft); } .hour { font-size: 12px; } .big { font-size: 50px; font-weight: 800; fill: var(--d-ink); } .unit { font-size: 12px; }
    .set { display: grid; gap: 1rem; } p { margin: 0; min-height: 4.6em; }
    @media (prefers-reduced-motion: reduce) { .mark { animation: none; } }`,
})
export class DayDialComponent {
  /** The guide gives its own text of the same shape. */
  @Input({ required: true }) docs!: Pick<DocsText, 'day'>;
  readonly periods = PERIODS;
  readonly flights = signal<Record<Period, number>>({ day: 60, evening: 14, night: 8 });
  readonly lden    = computed(() => ldenOf(this.flights(), SEL));
  readonly said    = () => this.flights().night ? fill(this.docs.day.say, this.flights().night * 10) : '';

  readonly marks = computed(() => PERIODS.flatMap(p => {
    const n = this.flights()[p.id], long = { day: 9, evening: 20, night: 38 }[p.id];
    return Array.from({ length: n }, (_, i) => {
      const hour = p.from + (i + .5) / n * p.hours;
      return { id: `${p.id}${i}`, period: p.id, path: `M${spot(hour, 116)}L${spot(hour, 116 - long)}` };
    });
  }));

  set(period: Period, count: number): void { this.flights.update(f => ({ ...f, [period]: count })); }
  arc(from: number, hours: number): string { return `M${spot(from + .08, 124)}A124 124 0 ${hours > 12 ? 1 : 0} 1 ${spot(from + hours - .08, 124)}`; }
  hourAt(h: number): { x: number; y: number } { return { x: 150 + 140 * Math.cos(turn(h)), y: 150 + 140 * Math.sin(turn(h)) }; }
}

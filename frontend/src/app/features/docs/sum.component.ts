import { ChangeDetectionStrategy, Component, Input, computed, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { locale } from '../../core/i18n/i18n';
import { NOISE_COLOURS, noiseCategory } from '../map/services/noise-level';
import { DocsText } from './docs-text';
import { together } from './sound';

const ONE = 60, MOST = 32;
/** Along the scale: 30 to 90 dB(A). */
const LOW = 30, HIGH = 90;

/** The four colours on one scale, and what happens when several aircraft are heard at once. */
@Component({
  selector: 'app-docs-sum',
  standalone: true,
  imports: [DecimalPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="fleet" aria-hidden="true">@for (i of places; track i) { <i [class.on]="i < count()">✈</i> }</div>
    <label>{{ docs.sum.count }} <output>{{ count() }}</output>
      <input type="range" min="1" [max]="most" [value]="count()" (input)="count.set(+$any($event.target).value)"></label>
    <div class="scale" aria-hidden="true">
      @for (b of bands; track b.from) { <span [style.flex]="b.to - b.from" [style.background]="b.colour">{{ b.name }}</span> }
      <b [style.left.%]="(level() - low) / (high - low) * 100"></b>
    </div>
    <div class="marks" aria-hidden="true">@for (m of [45, 60, 75]; track m) { <span [style.left.%]="(m - low) / (high - low) * 100">{{ m }}</span> }</div>
    <p aria-live="polite"><strong>{{ docs.sum.result }} {{ level() | number:'1.0-1' }} dB(A)</strong><br>{{ said() }}</p>`,
  styles: `
    .fleet { display: grid; grid-template-columns: repeat(16, 1fr); gap: 4px; font-size: clamp(.9rem, 2.4vw, 1.35rem); text-align: center; line-height: 1.3; }
    i { color: var(--d-line); font-style: normal; transform: rotate(-45deg) scale(.7); transition: color .2s, transform .3s cubic-bezier(.2, .9, .3, 1.6); } i.on { color: var(--d-accent); transform: rotate(-45deg); }
    .scale { position: relative; display: flex; gap: 2px; margin-top: 1.4rem; }
    .scale span { padding: .35rem 0; color: #fff; font-size: .8rem; font-weight: 600; text-align: center; } .scale span:first-child { border-radius: 8px 0 0 8px; } .scale span:nth-child(4) { border-radius: 0 8px 8px 0; }
    .scale b { position: absolute; top: -7px; bottom: -7px; width: 4px; margin-left: -2px; border-radius: 2px; background: var(--d-ink); box-shadow: 0 0 0 2px var(--d-card); transition: left .3s; }
    .marks { position: relative; height: 1.6rem; font-size: .8rem; color: var(--d-soft); } .marks span { position: absolute; top: .4rem; transform: translateX(-50%); }
    strong { font-size: 1.35rem; } p { margin: .8rem 0 0; }`,
})
export class SumComponent {
  @Input({ required: true }) docs!: DocsText;
  readonly most = MOST; readonly low = LOW; readonly high = HIGH;
  readonly places = Array.from({ length: MOST }, (_, i) => i);
  readonly count = signal(2);
  readonly level = computed(() => together(ONE, this.count()));
  get bands() { return [[LOW, 45], [45, 60], [60, 75], [75, HIGH]].map(([from, to], i) => ({ from, to, name: this.docs.scale[i], colour: NOISE_COLOURS[noiseCategory(from)] })); }
  said(): string {
    const more = Math.round((this.level() - ONE) * 10) / 10;
    return this.count() === 1 ? this.docs.sum.one : fill(this.docs.sum.more, this.count(), more);
  }
}
/** Puts numbers in the place of {0}, {1}… */
export const fill = (text: string, ...values: number[]): string => text.replace(/\{(\d)\}/g, (_, i) => values[+i].toLocaleString(locale()));

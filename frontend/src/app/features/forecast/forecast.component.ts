import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input } from '@angular/core';
import { TextPipe, tr } from '../../core/i18n/i18n';
import { BusyLevel, ForecastBlock, ForecastCell } from '../../core/models/forecast.models';
import { airportTime, dayLabel } from '../map/services/airport-time';
import { ForecastSceneComponent } from './forecast-scene.component';
import { ForecastStore } from './forecast-store';

/** How busy each station should be today and tomorrow, and how the last forecasts did: in a page, or in a window of the map. From Premium. */
@Component({
  selector: 'app-forecast',
  standalone: true,
  imports: [TextPipe, ForecastSceneComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './forecast.component.html',
  styleUrl: './forecast.component.scss',
  host: { '[class.is-window]': 'inWindow()' },
})
export class ForecastComponent {
  readonly store    = inject(ForecastStore);
  readonly inWindow = input(false);
  readonly forecast = this.store.forecast;
  readonly day      = this.store.day;
  readonly station  = this.store.station;
  readonly cells    = this.store.cells;
  readonly isPast   = this.store.isPast;
  readonly date     = this.store.date;
  readonly percent  = computed(() => { const s = this.forecast()?.score; return s ? { right: Math.round(100 * s.right), opposite: Math.round(100 * s.opposite) } : null; });
  /** Of the tallest bar of the day. */
  readonly most     = computed(() => Math.max(this.forecast()?.busyFrom ?? 1, ...this.cells().map(c => Math.max(c.passes ?? 0, c.heard ?? 0))));

  constructor() {
    this.store.load();
    inject(DestroyRef).onDestroy(() => this.store.stop());
  }

  choose(id: string): void { this.store.choose(id); }
  pick(index: number): void { this.store.stop(); this.store.go(index); }

  // ── What is written ──────────────────────────────────────────────────────

  readonly title = (date: string) => {
    const days = this.forecast()!.days;
    return date === days[0]?.date ? tr('Today') : date === days[1]?.date ? tr('Tomorrow') : dayLabel(date);
  };
  readonly time   = (utc: number) => airportTime(utc, this.forecast()!.timezone);
  readonly hour   = (h: number) => `${two(h)}:00`;
  readonly span   = (b: ForecastBlock) => `${two(b.hour)}:00 – ${two(b.hour + this.day()!.blockHours)}:00`;
  readonly level  = (l: BusyLevel) => l === 'Calm' ? tr('Calm') : l === 'Medium' ? tr('Medium|level') : tr('Busy');
  readonly expect = (c: ForecastCell) => c.passes === null ? ''
    : c.passes === 0 ? tr('no aircraft expected')
    : c.kind === 'departures' ? tr('about {0} aircraft, mostly takeoffs', c.passes)
    : c.kind === 'arrivals'   ? tr('about {0} aircraft, mostly landings', c.passes) : tr('about {0} aircraft', c.passes);
  readonly wind   = (b: ForecastBlock) => b.windKt === null ? tr('wind not forecast yet')
    : (b.windKt < 1 ? tr('no wind') : tr('wind from {0}°, {1} km/h', b.windFromDeg!, Math.round(b.windKt * 1.852)))
      + ' · ' + (b.runway ? tr('runway {0}', b.runway) : tr('runway direction not sure'));
  /** For who does not see the bars. */
  readonly spoken = (b: ForecastBlock, c: ForecastCell | undefined) => `${this.span(b)}, ${c?.level ? `${this.level(c.level)}, ${this.expect(c)}` : tr('not known')}`;
}

const two = (n: number) => String(n).padStart(2, '0');

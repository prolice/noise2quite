import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { LANGUAGES, TextPipe, chooseLanguage, language, tr } from '../../core/i18n/i18n';
import { BusyLevel, ForecastBlock, ForecastCell, NoiseForecast } from '../../core/models/forecast.models';
import { ApiService } from '../../core/services/api.service';
import { FlagComponent } from '../../shared/components/flag.component';
import { airportTime, dayLabel } from '../map/services/airport-time';

const STATION = 'n2q.forecast.station';

/** How busy each station should be today and tomorrow, and how the last forecasts did. From Premium. */
@Component({
  selector: 'app-forecast',
  standalone: true,
  imports: [RouterLink, TextPipe, FlagComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './forecast.component.html',
  styleUrl: './forecast.component.scss',
})
export class ForecastComponent {
  readonly languages = LANGUAGES;
  readonly language  = language();
  readonly chooseLanguage = chooseLanguage;
  readonly dayLabel  = dayLabel;

  readonly forecast = signal<NoiseForecast | null>(null);
  readonly problem  = signal<string | null>(null);
  /** Date shown; the first one is today. */
  readonly date     = signal<string | null>(null);
  private readonly wanted = signal(localStorage.getItem(STATION));

  readonly station = computed(() => { const all = this.forecast()?.stations ?? []; return all.find(s => s.id === this.wanted()) ?? all[0] ?? null; });
  readonly day     = computed(() => { const f = this.forecast(); return f ? [...f.days, ...f.past].find(d => d.date === this.date()) ?? f.days[0] : null; });
  readonly isPast  = computed(() => !!this.forecast()?.past.some(d => d === this.day()));
  readonly cells   = computed(() => this.day()?.stations[this.station()?.id ?? ''] ?? []);
  readonly percent = computed(() => { const s = this.forecast()?.score; return s ? { right: Math.round(100 * s.right), opposite: Math.round(100 * s.opposite) } : null; });

  constructor() {
    document.title = `${tr('Noise forecast')} – Noise2Quite`;
    inject(ApiService).getForecast().pipe(takeUntilDestroyed()).subscribe({
      next:  f => this.forecast.set(f),
      error: (e: HttpErrorResponse) => this.problem.set(e.status === 404 ? tr('There are not enough past days yet to make a forecast.') : tr('The server does not answer')),
    });
  }

  choose(id: string): void { this.wanted.set(id); localStorage.setItem(STATION, id); }

  // ── What is written ──────────────────────────────────────────────────────

  readonly title = (date: string) => {
    const days = this.forecast()!.days;
    return date === days[0]?.date ? tr('Today') : date === days[1]?.date ? tr('Tomorrow') : dayLabel(date);
  };
  readonly time   = (utc: number) => airportTime(utc, this.forecast()!.timezone);
  readonly span   = (b: ForecastBlock) => `${two(b.hour)}:00 – ${two(b.hour + this.forecast()!.blockHours)}:00`;
  readonly level  = (l: BusyLevel) => l === 'Calm' ? tr('Calm') : l === 'Medium' ? tr('Medium|level') : tr('Busy');
  readonly expect = (c: ForecastCell) => c.passes === null ? ''
    : c.passes === 0 ? tr('no aircraft expected')
    : c.kind === 'departures' ? tr('about {0} aircraft, mostly takeoffs', c.passes)
    : c.kind === 'arrivals'   ? tr('about {0} aircraft, mostly landings', c.passes) : tr('about {0} aircraft', c.passes);
  readonly wind   = (b: ForecastBlock) => b.windKt === null ? tr('wind not forecast yet')
    : (b.windKt < 1 ? tr('no wind') : tr('wind from {0}°, {1} km/h', b.windFromDeg!, Math.round(b.windKt * 1.852)))
      + ' · ' + (b.runway ? tr('runway {0}', b.runway) : tr('runway direction not sure'));
}

const two = (n: number) => String(n).padStart(2, '0');

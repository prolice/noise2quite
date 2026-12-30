import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { Subject, catchError, debounceTime, of, switchMap } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FeatureSettings, ForecastTrial, SweepPoint } from '../../../core/models/setting.models';
import { AdminPageComponent } from '../shared/admin-page.component';
import { SettingKnobsComponent } from '../shared/setting-knobs.component';
import { SettingLab } from '../shared/setting-lab';
import { BOX, FORECAST_KNOBS, changedCells, curveLine, pairs, points, signed, sweepShape, xOf, yOf } from './forecast-lab-figures';
import { TextPipe, tr, figure, colon } from '../../../core/i18n/i18n';

const LEVELS = ['Calm', 'Medium', 'Busy'] as const;

/** Settings of the noise forecast: each change makes the forecasts of the past days again, beside what the stations heard. */
@Component({
  selector: 'app-admin-forecast',
  standalone: true,
  imports: [AdminPageComponent, SettingKnobsComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-forecast.component.html',
  styleUrls: ['../shared/setting-lab.scss', './admin-forecast.component.scss'],
})
export class AdminForecastComponent extends SettingLab<ForecastTrial> {
  protected readonly path = 'forecast';
  readonly texts  = FORECAST_KNOBS;
  readonly box    = BOX;
  readonly levels = LEVELS;
  readonly word   = (level: string): string => ({ Calm: tr('Calm'), Medium: tr('Medium|level'), Busy: tr('Busy') }[level] ?? level);
  readonly points = points;
  readonly figure = figure;
  readonly colon = colon;
  readonly signed = signed;
  readonly xOf    = xOf;
  readonly yOf    = yOf;
  readonly curveLine = curveLine;
  readonly quarters  = [0, .25, .5, .75, 1];

  readonly picked = signal('sameWeekday');
  readonly sweep  = signal<SweepPoint[]>([]);
  private readonly sweeps = new Subject<void>();

  readonly shape   = computed(() => sweepShape(this.sweep(), this.draft()?.[this.picked()] ?? 0));
  readonly names   = computed(() => new Map(this.result()?.stations.map(s => [s.id, s.name]) ?? []));
  readonly station = computed(() => { const r = this.result(); return r?.before && r.after ? pairs(r.before.byStation, r.after.byStation, this.names()) : []; });
  readonly moved   = computed(() => { const r = this.result(); return changedCells(r?.before?.tomorrow ?? null, r?.after?.tomorrow ?? null); });
  readonly winds   = computed(() => (this.result()?.winds ?? []).filter(w => Math.abs(w.kt) <= 20).map(w => ({ ...w, share: w.first / (w.first + w.second), x: xOf((w.kt + 20) / 40), r: 2.5 + Math.min(8, Math.sqrt(w.hours)) })));

  constructor() {
    super();
    document.title = tr('Forecast settings – Noise2Quite');
    this.sweeps.pipe(debounceTime(500), switchMap(() => this.draft() ? this.admin.sweepForecast(this.draft()!, this.picked()).pipe(catchError(() => of([]))) : of([])), takeUntilDestroyed(this.leaving))
      .subscribe(s => this.sweep.set(s));
    this.load();
  }

  protected question(draft: FeatureSettings): object { this.sweeps.next(); return draft; }
  pick(name: string): void { if (name !== this.picked()) { this.picked.set(name); this.sweep.set([]); this.sweeps.next(); } }

  /** Better is up, except for the two errors. */
  readonly tone = (change: number, lowerIsBetter = false) => Math.abs(change) < .05 ? '' : (change > 0) !== lowerIsBetter ? 'up' : 'down';
  readonly part = (n: number, all: number) => all ? Math.round(100 * n / all) : 0;
  readonly blockLevel = (id: string, i: number) => this.result()?.before?.tomorrow?.stations[id]?.[i]?.level;
}

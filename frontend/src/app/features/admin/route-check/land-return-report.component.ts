import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { LANGUAGES, TextPipe, language, tr } from '../../../core/i18n/i18n';
import { HistoryDay } from '../../../core/models/history.models';
import { RouteChecks } from '../../../core/models/route-check.models';
import { ApiService } from '../../../core/services/api.service';
import { dayLabel } from '../../map/services/airport-time';
import { ReturnDay, datesBetween, daysBetween, lowOf, returnsOf } from './land-return-figures';

/**
 * The report of the returns over land for a period, at an airport that has this rule. The days are read one after the other, since
 * the server is small, and the browser adds them up and writes the document.
 */
@Component({
  selector: 'app-land-return-report',
  standalone: true,
  imports: [TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="lr" role="group" [attr.aria-label]="'Return over land report' | t">
      <label>{{ 'From' | t }}
        <select [disabled]="busy()" (change)="from.set($any($event.target).value)">@for (d of past(); track d.date) { <option [value]="d.date" [selected]="d.date === from()">{{ name(d.date) }}</option> }</select></label>
      <label>{{ 'To' | t }}
        <select [disabled]="busy()" (change)="to.set($any($event.target).value)">@for (d of past(); track d.date) { <option [value]="d.date" [selected]="d.date === to()">{{ name(d.date) }}</option> }</select></label>
      <button type="button" class="b b--main" [disabled]="busy() || !past().length" [attr.aria-busy]="busy()" (click)="make()">{{ busy() ? step() : ('Report of the returns, PDF ({0})' | t:reportLanguage) }}</button>
      @if (busy()) { <button type="button" class="b" (click)="stop()">{{ 'Cancel' | t }}</button> }
    </div>
    @if (note(); as n) { <p class="lr__note" [class.lr__note--bad]="n.bad" [attr.role]="n.bad ? 'alert' : 'status'">{{ n.text }}</p> }`,
  styleUrls: ['../_admin-shared.scss', '../measures/measures.component.scss'],
  styles: `
    :host { display: block; }
    .lr { display: flex; flex-wrap: wrap; gap: .6rem; align-items: end; label { display: grid; gap: .2rem; color: var(--soft); font-size: .74rem; font-weight: 600; } }
    select { min-width: 9rem; padding: .5rem .6rem; border: 1px solid var(--line); border-radius: 8px; background: var(--card); color: var(--ink); font: inherit; font-size: .82rem; }
    .lr__note { margin: .5rem 0 0; color: var(--ink); font-size: .82rem; } .lr__note--bad { font-weight: 600; }`,
})
export class LandReturnReportComponent {
  private readonly api = inject(ApiService);
  readonly days = input.required<readonly HistoryDay[]>();
  readonly zone = input.required<string>();

  /** Days that are over, the latest first. */
  readonly past = computed(() => this.days().filter(d => d.toUtc <= Date.now() / 1000).sort((a, b) => b.date.localeCompare(a.date)));
  readonly to   = linkedSignal(() => this.past()[0]?.date ?? '');
  /** A week, to begin with. */
  readonly from = linkedSignal(() => this.past()[Math.min(6, this.past().length - 1)]?.date ?? '');
  readonly busy = signal(false);
  readonly step = signal('');
  readonly note = signal<{ text: string; bad: boolean } | null>(null);
  readonly reportLanguage = LANGUAGES.find(l => l.id === language())?.name ?? 'English';
  readonly name = dayLabel;
  private run = 0;

  constructor() { inject(DestroyRef).onDestroy(() => this.stop()); }

  stop(): void { this.run++; this.busy.set(false); }

  async make(): Promise<void> {
    if (this.busy() || !this.from() || !this.to()) return;
    const run = ++this.run, [from, to] = [this.from(), this.to()].sort(), known = new Map(daysBetween(this.days(), from, to).map(d => [d.date, d])), dates = datesBetween(from, to);
    const stopped = () => run !== this.run;
    this.busy.set(true); this.note.set(null); this.step.set(tr('Preparing…'));
    try {
      const days: ReturnDay[] = [];
      for (const date of dates) {
        this.step.set(tr('Reading the days… {0} / {1}', days.length + 1, dates.length));
        const day = known.get(date);
        days.push({ date, recorded: day?.recorded ?? 0, checks: day ? await this.read(day) : null });
        if (stopped()) return;
      }
      const read = days.flatMap(d => d.checks ?? []), limitFt = read.at(-1)?.landReturnFt;
      if (!read.length) { this.note.set({ text: tr('None of these days could be read. Try again in a moment.'), bad: true }); return; }
      // Changed or turned off while the days were read: they were not judged alike.
      if (limitFt == null || read.some(r => r.landReturnFt !== limitFt)) { this.note.set({ text: tr('The least altitude of this airport was changed or turned off meanwhile. Load the page again.'), bad: true }); return; }

      const [{ newSitePdf }, { writeReturnReport }, { drawReturnMap }] = await Promise.all([import('../../../core/report/site-report'), import('./land-return-report-pdf'), import('./land-return-map')]);
      this.step.set(tr('Drawing the map…'));
      const all = returnsOf(days, this.zone()), numbers = new Map(lowOf(all).map(r => [r.flight, r.number]));
      const map = await drawReturnMap(all.map(r => ({ lat: r.back.lat, lon: r.back.lon, status: r.back.status, number: numbers.get(r.flight) ?? null })))
        .catch(error => { console.warn('[LandReturnReport] no map', error); return null; });
      if (stopped()) return;
      this.step.set(tr('Writing the report…'));
      const pdf = await newSitePdf(), airport = read[0].airport;
      await writeReturnReport(pdf, { airport, timezone: this.zone(), limitFt, from, to, days }, Date.now() / 1000, map);
      if (stopped()) return;
      pdf.save(`return-over-land_${airport}_${from}_${to}_${language()}.pdf`);
      const lost = days.length - read.length;
      this.note.set({ text: `✓ ${tr('Report downloaded.')}${lost ? ` ${tr('Days without data: {0}. The report names them.', lost)}` : ''}`, bad: false });
    } catch (error) {
      if (stopped()) return;
      console.error('[LandReturnReport]', error);
      this.note.set({ text: tr('The report could not be made. Try again in a moment.'), bad: true });
    } finally { if (!stopped()) this.busy.set(false); }
  }

  /** Null when the day could not be read, twice. */
  private async read(day: HistoryDay): Promise<RouteChecks | null> {
    for (let tries = 0; tries < 2; tries++)
      try {
        const kept = await firstValueFrom(this.api.getRouteChecks(day.fromUtc, day.toUtc));
        // Kept with other rules, perhaps before this one existed: it would look like a day without any return.
        return kept.stored && !kept.stored.current ? await firstValueFrom(this.api.getRouteChecks(day.fromUtc, day.toUtc, false, true)) : kept;
      } catch (error) { console.warn('[LandReturnReport]', day.date, error); }
    return null;
  }
}

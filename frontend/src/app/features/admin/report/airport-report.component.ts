import { ChangeDetectionStrategy, Component, OnDestroy, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AirportReportDay, AirportReportHead } from '../../../core/models/night.models';
import { AdminService } from '../../../core/services/admin.service';
import { newPdf } from '../../map/report/noise-report-pdf';
import { buildAirportReport } from './airport-report';
import { writeAirportReport } from './airport-report-pdf';

/** Asks for whole days, the last 30 at first, and makes the PDF report of all the stations. */
@Component({
  selector: 'app-airport-report',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Airport noise report (PDF)</h2>
    <p>All public stations together: map, levels, every day, traffic, loudest flights, formulas of the model, ISO and scientific references.</p>
    @if (head(); as h) {
      <div class="ar__row">
        <div class="ar__quick" role="group" aria-label="Period">
          @for (q of quick; track q.days) { <button type="button" [attr.aria-pressed]="isLast(q.days)" [disabled]="busy()" (click)="last(q.days)">{{ q.name }}</button> }
        </div>
        <label>From <input type="date" [value]="from()" [min]="h.days[0]" [max]="h.days[h.days.length - 1]" [disabled]="busy()" (change)="from.set($any($event.target).value)"></label>
        <label>To <input type="date" [value]="to()" [min]="h.days[0]" [max]="h.days[h.days.length - 1]" [disabled]="busy()" (change)="to.set($any($event.target).value)"></label>
        <button type="button" class="ar__main" [disabled]="busy() || !!problem()" (click)="make()">{{ busy() ? step() : '📄 Download the PDF' }}</button>
        @if (busy()) { <button type="button" class="ar__cancel" (click)="cancel()">Cancel</button> }
      </div>
      @if (busy()) { <progress [value]="done()" [max]="asked().length" aria-label="Days read"></progress> }
    } @else if (!failure()) { <p role="status">Loading the days available…</p> }
    @if (problem() || failure(); as text) { <p class="ar__bad" role="alert">⚠ {{ text }} @if (!head()) { <button type="button" (click)="load()">Retry</button> }</p> }
    @if (note(); as text) { <p role="status">{{ text }}</p> }
  `,
  styles: [`
    :host { display: grid; gap: .7rem; padding: 1.1rem 1.2rem; border-radius: 14px; background: var(--card); border: 1px solid var(--noise); color: var(--ink); font-size: .82rem; }
    h2, p { margin: 0; } h2 { font-size: 1rem; } p { color: var(--soft); }
    .ar__row { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem .9rem; }
    .ar__quick { display: inline-flex; padding: 3px; border-radius: 9px; background: var(--raised); button { border: 0; background: none; color: var(--soft); } button[aria-pressed='true'] { background: var(--card); color: var(--ink); box-shadow: 0 1px 3px rgba(0,0,0,.2); } }
    label { display: inline-flex; align-items: center; gap: .4rem; font-weight: 600; }
    input { height: 34px; padding: 0 .5rem; font-family: inherit; font-size: .8rem; color: var(--ink); background: var(--card); border: 1px solid var(--line); border-radius: 8px; }
    button { min-height: 32px; padding: 0 .8rem; font-family: inherit; font-size: .78rem; font-weight: 600; color: var(--ink); background: var(--card); border: 1px solid var(--line); border-radius: 7px; cursor: pointer; &:disabled { opacity: .6; cursor: default; } }
    .ar__main { min-width: 190px; min-height: 36px; color: #fff; background: #1d4ed8; border-color: #1d4ed8; font-variant-numeric: tabular-nums; }
    :focus-visible { outline: 2px solid var(--noise); outline-offset: 2px; }
    progress { width: 100%; height: 6px; accent-color: var(--noise); }
    .ar__bad { color: var(--bad); }
  `],
})
export class AirportReportComponent implements OnDestroy {
  private readonly api = inject(AdminService);

  readonly quick = [{ name: 'Yesterday', days: 1 }, { name: '7 days', days: 7 }, { name: '30 days', days: 30 }];
  readonly head  = signal<AirportReportHead | null>(null);
  readonly from  = signal('');
  readonly to    = signal('');
  readonly busy  = signal(false);
  readonly done  = signal(0);
  readonly writing = signal(false);
  readonly failure = signal('');
  readonly note    = signal('');
  readonly asked   = computed(() => (this.head()?.days ?? []).filter(d => d >= this.from() && d <= this.to()));
  readonly problem = computed(() => this.head() && !this.asked().length ? 'Choose a period within the days available.' : '');
  readonly step    = computed(() => this.writing() ? 'Writing the PDF…' : `Reading day ${Math.min(this.done() + 1, this.asked().length)} of ${this.asked().length}…`);
  private run = 0;

  constructor() { this.load(); }
  ngOnDestroy(): void { this.run++; }

  load(): void {
    this.failure.set('');
    this.api.getAirportReport().subscribe({ next: h => { this.head.set(h); this.last(30); }, error: () => this.failure.set('The days could not be loaded.') });
  }
  last(count: number): void { const d = this.head()!.days; this.from.set(d[Math.max(0, d.length - count)]); this.to.set(d[d.length - 1]); this.note.set(''); }
  isLast(count: number): boolean { const d = this.head()!.days; return this.to() === d[d.length - 1] && this.from() === d[Math.max(0, d.length - count)]; }
  cancel(): void { this.run++; this.busy.set(false); }

  async make(): Promise<void> {
    const run = ++this.run, head = this.head()!, dates = this.asked(), parts: AirportReportDay[] = [];
    this.busy.set(true); this.writing.set(false); this.done.set(0); this.failure.set(''); this.note.set('');
    try {
      // One after the other: the server is small.
      for (const date of dates) {
        parts.push(await firstValueFrom(this.api.getAirportReportDay(date)));
        if (run !== this.run) return;
        this.done.set(parts.length);
      }
      const report = buildAirportReport(head, parts);
      if (report.missing === dates.length * head.stations.length) { this.failure.set('Nothing is computed for this period: catch up first.'); return; }
      this.writing.set(true);
      const pdf = await newPdf();
      await writeAirportReport(pdf, report, Date.now() / 1000);
      if (run !== this.run) return;
      pdf.save(`airport-noise-report_${head.airport}_${report.from}_${report.to}.pdf`);
      this.note.set(`✓ Report downloaded.${report.missing ? ` ${report.missing} days of a station are missing, and the report says so: catch up to complete it.` : ''}`);
    } catch (error) {
      console.error('[AirportReport]', error);
      if (run === this.run) this.failure.set('The report could not be made. Try again in a moment.');
    } finally { if (run === this.run) this.busy.set(false); }
  }
}

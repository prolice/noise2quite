import { ChangeDetectionStrategy, Component, OnDestroy, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AirportReportDay, AirportReportHead } from '../../../core/models/night.models';
import { AdminService } from '../../../core/services/admin.service';
import { language, LANGUAGES, TextPipe, tr } from '../../../core/i18n/i18n';
import { ReportMap } from '../../../core/report/map-picture';
import { newSitePdf } from '../../../core/report/site-report';
import { ApiService } from '../../../core/services/api.service';
import { addFormulaFonts } from '../../map/report/noise-report-pdf';
import { drawnPasses } from '../../map/report/station-map';
import { AirportPlaces, drawFlightMap, drawLevelMap } from './airport-map';
import { AirportReport, buildAirportReport } from './airport-report';
import { DRAWN, loudestFlights, writeAirportReport } from './airport-report-pdf';

/** Asks for whole days, the last 30 at first, and makes the PDF report of all the stations, in the language of the reader. */
@Component({
  selector: 'app-airport-report',
  standalone: true,
  imports: [TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>{{ 'Airport noise report (PDF)' | t }}</h2>
    <p>{{ 'All public stations together: maps, levels, every day, traffic, loudest flights, formulas of the model, ISO and scientific references. The report is written in the language you chose for the site.' | t }}</p>
    @if (head(); as h) {
      <div class="ar__row">
        <div class="ar__quick" role="group" [attr.aria-label]="'Period' | t">
          @for (q of quick; track q.days) { <button type="button" [attr.aria-pressed]="isLast(q.days)" [disabled]="busy()" (click)="last(q.days)">{{ q.name }}</button> }
        </div>
        <label>{{ 'From' | t }} <input type="date" [value]="from()" [min]="h.days[0]" [max]="h.days[h.days.length - 1]" [disabled]="busy()" (change)="from.set($any($event.target).value)"></label>
        <label>{{ 'To' | t }} <input type="date" [value]="to()" [min]="h.days[0]" [max]="h.days[h.days.length - 1]" [disabled]="busy()" (change)="to.set($any($event.target).value)"></label>
        <button type="button" class="ar__main" [disabled]="busy() || !!problem()" (click)="make()">{{ busy() ? step() : ('PDF report ({0})' | t:reportLanguage) }}</button>
        @if (busy()) { <button type="button" class="ar__cancel" (click)="cancel()">{{ 'Cancel' | t }}</button> }
      </div>
      @if (busy()) { <progress [value]="done()" [max]="asked().length" [attr.aria-label]="'Days read' | t"></progress> }
    } @else if (!failure()) { <p role="status">{{ 'Loading the days available…' | t }}</p> }
    @if (problem() || failure(); as text) { <p class="ar__bad" role="alert">⚠ {{ text }} @if (!head()) { <button type="button" (click)="load()">{{ 'Retry' | t }}</button> }</p> }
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
  private readonly tracks = inject(ApiService);
  readonly reportLanguage = LANGUAGES.find(l => l.id === language())?.name ?? 'English';

  readonly quick = [{ name: tr('Yesterday'), days: 1 }, { name: tr('{0} days', 7), days: 7 }, { name: tr('{0} days', 30), days: 30 }];
  readonly head  = signal<AirportReportHead | null>(null);
  readonly from  = signal('');
  readonly to    = signal('');
  readonly busy  = signal(false);
  readonly done  = signal(0);
  readonly writing = signal('');
  readonly failure = signal('');
  readonly note    = signal('');
  readonly asked   = computed(() => (this.head()?.days ?? []).filter(d => d >= this.from() && d <= this.to()));
  readonly problem = computed(() => this.head() && !this.asked().length ? tr('Choose a period within the days available.') : '');
  readonly step    = computed(() => this.writing() || tr('Reading day {0} of {1}…', Math.min(this.done() + 1, this.asked().length), this.asked().length));
  private run = 0;

  constructor() { this.load(); }
  ngOnDestroy(): void { this.run++; }

  load(): void {
    this.failure.set('');
    this.api.getAirportReport().subscribe({ next: h => { this.head.set(h); this.last(30); }, error: () => this.failure.set(tr('The days could not be loaded.')) });
  }
  last(count: number): void { const d = this.head()!.days; this.from.set(d[Math.max(0, d.length - count)]); this.to.set(d[d.length - 1]); this.note.set(''); }
  isLast(count: number): boolean { const d = this.head()!.days; return this.to() === d[d.length - 1] && this.from() === d[Math.max(0, d.length - count)]; }
  cancel(): void { this.run++; this.busy.set(false); }

  async make(): Promise<void> {
    const run = ++this.run, head = this.head()!, dates = this.asked(), parts: AirportReportDay[] = [];
    this.busy.set(true); this.writing.set(''); this.done.set(0); this.failure.set(''); this.note.set('');
    try {
      // One after the other: the server is small.
      for (const date of dates) {
        parts.push(await firstValueFrom(this.api.getAirportReportDay(date)));
        if (run !== this.run) return;
        this.done.set(parts.length);
      }
      const report = buildAirportReport(head, parts);
      if (report.missing === dates.length * head.stations.length) { this.failure.set(tr('Nothing is computed for this period: catch up first.')); return; }
      this.writing.set(tr('Reading the tracks…'));
      const places: AirportPlaces = {
        runways: head.runways.map(w => [[w[0], w[1]], [w[2], w[3]]]),
        stations: report.stations.map(s => ({ id: s.station.id, lat: s.station.lat, lon: s.station.lon, lden: s.levels.lden })),
      };
      const flights = await this.flightMap(report, places, run);
      if (run !== this.run) return;
      this.writing.set(tr('Drawing the map…'));
      const levels = await drawLevelMap(places).catch(() => null);
      if (run !== this.run) return;
      this.writing.set(tr('Writing the PDF…'));
      const pdf = await addFormulaFonts(await newSitePdf());
      await writeAirportReport(pdf, report, Date.now() / 1000, { levels, flights });
      if (run !== this.run) return;
      pdf.save(`airport-noise-report_${head.airport}_${report.from}_${report.to}_${language()}.pdf`);
      this.note.set(`✓ ${tr('Report downloaded.')}` + (report.missing ? ` ${tr('{0} days of a station are missing, and the report says so: catch up to complete it.', report.missing)}` : ''));
    } catch (error) {
      console.error('[AirportReport]', error);
      if (run === this.run) this.failure.set(tr('The report could not be made. Try again in a moment.'));
    } finally { if (run === this.run) this.busy.set(false); }
  }

  /** The loudest flights on the map: a few minutes of track around each, one after the other. Without them the report is still made. */
  private async flightMap(report: AirportReport, places: AirportPlaces, run: number): Promise<ReportMap | null> {
    const ranked = loudestFlights(report.events, DRAWN);
    try {
      const around = [];
      for (const flight of ranked) {
        const utc = Math.floor(Date.parse(flight.loudestUtc) / 1000);
        around.push((await firstValueFrom(this.tracks.getHistoryTracks(utc - 240, utc + 240))).tracks);
        if (run !== this.run) return null;
      }
      return await drawFlightMap(places, drawnPasses(ranked, around));
    } catch (error) {
      console.warn('[AirportReport] no map of the flights', error);
      return null;
    }
  }
}

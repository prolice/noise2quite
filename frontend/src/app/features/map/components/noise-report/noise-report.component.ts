import { ChangeDetectionStrategy, Component, Input, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../../../../core/services/api.service';
import { HistoryDays } from '../../../../core/models/history.models';
import { NoisePass, StationNoise } from '../../../../core/models/geo-json.models';
import { airportUtc, fullTime } from '../../services/airport-time';
import { MAX_DAYS, ReportStation, buildReport, requests } from '../../report/noise-report';
import { ReportMap } from '../../../../core/report/map-picture';
import { newSitePdf } from '../../../../core/report/site-report';
import { addFormulaFonts, loudestPasses, writeReport } from '../../report/noise-report-pdf';
import { drawStationMap, stationMapData } from '../../report/station-map';
import { TextPipe, tr } from '../../../../core/i18n/i18n';

/** Asks for a period, yesterday at first, and makes the PDF report of one station. */
@Component({
  selector: 'app-noise-report',
  standalone: true,
  imports: [TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h4>{{ 'Noise report (PDF)' | t }}</h4>
    <p>{{ 'Indicators of Directive 2002/49/EC, graphs, every aircraft pass, formulas of the model, limits and references.' | t }}</p>
    @if (known(); as k) {
      <div class="nr__pair">
        <label>{{ 'From' | t }} <input type="datetime-local" [value]="from()" [min]="earliest()" [max]="latest()" [disabled]="busy()" (change)="from.set($any($event.target).value)"></label>
        <label>{{ 'To' | t }} <input type="datetime-local" [value]="to()" [min]="earliest()" [max]="latest()" [disabled]="busy()" (change)="to.set($any($event.target).value)"></label>
      </div>
      <small>{{ '{0} airport time. Available since {1}.' | t:k.airport:earliest().replace('T', ' ') }} {{ k.daysBack < k.memberDays ? ('Sign in to go back {0} days.' | t:k.memberDays) : '' }}</small>
      <div class="nr__actions">
        <button type="button" class="nr__main" [disabled]="busy() || problem() !== null" (click)="make()">{{ busy() ? progress() : ('Download the PDF' | t) }}</button>
        @if (busy()) { <button type="button" (click)="cancel()">{{ 'Cancel' | t }}</button> }
        @else { <button type="button" (click)="yesterday()">{{ 'Yesterday' | t }}</button> }
      </div>
      @if (problem() ?? failure(); as text) { <p class="nr__problem" role="alert">{{ text }}</p> }
    } @else if (failure(); as text) {
      <p class="nr__problem" role="alert">{{ text }}</p>
      <button type="button" (click)="load()">{{ 'Retry' | t }}</button>
    } @else { <p role="status">{{ 'Loading the days available…' | t }}</p> }
    <p class="nr__virtual">{{ 'This is a virtual station: the report says on every page that its levels are computed, not measured.' | t }}</p>
  `,
  styles: [`
    :host { display: flex; flex-direction: column; gap: 0.7rem; font-size: 0.75rem; line-height: 1.45; color: var(--np-ink); }
    h4, p { margin: 0; } h4 { font-size: 0.9rem; color: var(--np-strong); } small { color: var(--np-soft); }
    .nr__pair { display: flex; flex-wrap: wrap; gap: 0.7rem;
      label { flex: 1 1 150px; display: grid; gap: 0.2rem; font-weight: 600; } }
    input { min-width: 0; min-height: 34px; padding: 0 0.5rem; font: inherit; color: var(--np-strong); background: var(--np-card); border: 1px solid var(--np-edge); border-radius: 7px; }
    .nr__actions { display: flex; gap: 0.5rem; }
    button { min-height: 34px; padding: 0 0.9rem; font: 600 0.75rem/1 inherit; color: var(--np-btn-ink); background: var(--np-btn); border: 1px solid var(--np-edge); border-radius: 7px; cursor: pointer;
      &:hover:enabled { border-color: var(--np-link); } &:disabled { cursor: default; opacity: 0.6; } }
    .nr__main { flex: 1; color: #fff; background: #1d4ed8; border-color: #3b82f6; font-variant-numeric: tabular-nums; }
    :focus-visible { outline: 2px solid var(--np-link); outline-offset: 1px; }
    .nr__problem { color: var(--np-warn); }
    .nr__virtual { padding-top: 0.6rem; border-top: 1px solid var(--np-line); color: var(--np-soft); }
  `],
})
export class NoiseReportComponent implements OnInit, OnDestroy {
  @Input({ required: true }) station!: ReportStation;

  private readonly api = inject(ApiService);

  readonly known    = signal<HistoryDays | null>(null);
  /** "yyyy-MM-ddTHH:mm" at the airport, like the fields. */
  readonly from     = signal('');
  readonly to       = signal('');
  readonly busy     = signal(false);
  readonly progress = signal('');
  readonly failure  = signal<string | null>(null);

  /** Yesterday is not there until the night's download. */
  private readonly recorded = computed(() => this.known()!.days.filter(d => d.recorded > 0.1));   // as the replay: the first hour of yesterday comes with the day before
  readonly earliest = computed(() => this.day(-this.known()!.daysBack));
  /** The hours of today that are not recorded yet would count as missing. */
  readonly latest   = computed(() => this.field(Math.max(0, ...this.recorded().map(d => d.toUtc))));
  readonly problem  = computed(() => {
    const [from, to] = [this.from(), this.to()];
    if (!from || !to) return tr('Give a start and an end.');
    if (to <= from) return tr('The end must be after the start.');
    if (from < this.earliest()) return tr('This start is too far back.');
    if (to > this.latest()) return tr('There is no data after {0}.', this.latest().replace('T', ' '));
    if (requests(this.utc(from), this.utc(to), this.known()!.timezone).length > MAX_DAYS) return tr('{0} days at most.', MAX_DAYS);
    return null;
  });

  private run = 0;

  ngOnInit(): void { void this.load(); }
  ngOnDestroy(): void { this.run++; }

  async load(): Promise<void> {
    this.failure.set(null);
    try {
      this.known.set(await firstValueFrom(this.api.getHistoryDays()));
      this.yesterday();
    } catch { this.failure.set(tr('The past days could not be loaded.')); }
  }

  yesterday(): void {
    const last = this.recorded().reduce<HistoryDays['days'][number] | null>((a, d) => a && a.toUtc >= d.toUtc ? a : d, null);
    if (last) { this.from.set(this.field(last.fromUtc)); this.to.set(this.field(last.toUtc)); }
  }

  cancel(): void { this.run++; this.busy.set(false); }

  async make(): Promise<void> {
    const run = ++this.run, { timezone, airport } = this.known()!, asked = requests(this.utc(this.from()), this.utc(this.to()), timezone), parts: StationNoise[] = [];
    this.busy.set(true);
    this.failure.set(null);
    try {
      // One day after the other: the server computes each one.
      for (const [i, r] of asked.entries()) {
        this.progress.set(asked.length > 1 ? tr('Computing day {0} of {1}…', i + 1, asked.length) : tr('Computing…'));
        parts.push(await firstValueFrom(this.api.getHistoryPointNoise(this.station.id, r.from, r.to)));
        if (run !== this.run) return;
      }
      const report = buildReport(this.station, airport, timezone, parts);
      this.progress.set(tr('Drawing the map…'));
      const map = await this.map(loudestPasses(report.passes));
      if (run !== this.run) return;
      this.progress.set(tr('Writing the PDF…'));
      const pdf = await addFormulaFonts(await newSitePdf());
      await writeReport(pdf, report, parts, Date.now() / 1000, map);
      if (run === this.run) pdf.save(`noise-report_${this.station.id}_${this.from().slice(0, 10)}_${this.to().slice(0, 10)}.pdf`);
    } catch (error) {
      console.error('[NoiseReport]', error);
      if (run === this.run) this.failure.set(tr('The report could not be made. Try again in a moment.'));
    } finally {
      if (run === this.run) this.busy.set(false);
    }
  }

  /** The loudest passes around the station. The report is made without it when the tracks or the map cannot be read. */
  private async map(ranked: NoisePass[]): Promise<ReportMap | null> {
    if (!ranked.length) return null;
    try {
      const points = await firstValueFrom(this.api.getPoints()), tracks = [];
      // A few minutes around each pass, one after the other: the server is small.
      for (const pass of ranked) {
        const utc = Math.floor(Date.parse(pass.loudestUtc) / 1000);
        tracks.push((await firstValueFrom(this.api.getHistoryTracks(utc - 240, utc + 240))).tracks);
      }
      const others = points.features.filter(p => p.properties.enabled !== false).map(p => ({ id: p.properties.id, lat: p.geometry.coordinates[1], lon: p.geometry.coordinates[0] }));
      return await drawStationMap(stationMapData(this.station, others, ranked, tracks));
    } catch (error) {
      console.warn('[NoiseReport] no map', error);
      return null;
    }
  }

  private utc(field: string): number { return airportUtc(field.slice(0, 10), field.slice(11, 16), this.known()!.timezone); }
  private field(utc: number): string { return fullTime(utc, this.known()!.timezone).slice(0, 16).replace(' ', 'T'); }
  /** Start of a day at the airport, counted from today. */
  private day(offset: number): string {
    const today = Date.parse(`${this.field(Date.now() / 1000).slice(0, 10)}T12:00Z`);
    return `${new Date(today + offset * 86_400_000).toISOString().slice(0, 10)}T00:00`;
  }
}

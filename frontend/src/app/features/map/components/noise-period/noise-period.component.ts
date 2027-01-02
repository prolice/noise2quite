import { ChangeDetectionStrategy, Component, Input, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { Subscription } from 'rxjs';
import { DayLevel, PeriodNoise } from '../../../../core/models/geo-json.models';
import { ApiService } from '../../../../core/services/api.service';
import { HelpComponent } from '../../../../core/help/help.component';
import { tenth, TextPipe, locale, tr } from '../../../../core/i18n/i18n';

const W = 320, H = 96, LEFT = 24, BOTTOM = 14, TOP = 6;
const DAY_MS = 86_400_000;
/** Guidelines of 2018, as in the guide (guide-maths.ts). */
const WHO = { lden: 45, lnight: 40 };

/** Lden of a station over the past weeks, from what the server computes each morning. Colours come from the popup. */
@Component({
  selector: 'app-noise-period',
  standalone: true,
  imports: [DecimalPipe, HelpComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="per__choice" role="group" [attr.aria-label]="'Period' | t">
      @for (c of choices; track c.days) {
        <button type="button" [attr.aria-pressed]="days() === c.days" (click)="load(c.days)">{{ c.name }}</button>
      }
    </div>
    @if (!isPublic) {
      <p class="per__note">{{ 'The noise over many days is computed each morning for the public stations only. For your own point, the History tab gives the day of the replay.' | t }}</p>
    } @else if (failed()) {
      <p class="per__note">{{ 'The levels could not be loaded.' | t }} <button type="button" class="per__retry" (click)="load(days())">{{ 'Retry' | t }}</button></p>
    } @else if (found(); as f) {
      @if (f.days.length === 0) {
        <p class="per__note">{{ 'No day is computed yet for this station. The noise of the day before is added each morning.' | t }}</p>
      } @else {
        <div class="per__lden">
          <b>{{ level(f.levels.lden_dB) }}</b>
          <span><strong>Lden, dB(A)</strong><br>{{ '{0} of {1} days computed' | t:f.days.length:f.daysAsked }}</span>
          <app-help topic="lden"/>
        </div>
        <table class="per__table">
          <tr><th>{{ 'Mean level' | t }}</th><th>dB(A)</th><th>{{ 'Recorded' | t }}</th></tr>
          <tr><td>{{ 'Day, 7–19 h' | t }}</td><td>{{ level(f.levels.day.leq_dB) }}</td><td>{{ f.levels.day.hoursRecorded | number:'1.0-0' }} h</td></tr>
          <tr><td>{{ 'Evening, 19–23 h' | t }}</td><td>{{ level(f.levels.evening.leq_dB) }}</td><td>{{ f.levels.evening.hoursRecorded | number:'1.0-0' }} h</td></tr>
          <tr><td>{{ 'Night, 23–7 h' | t }}</td><td>{{ level(f.levels.night.leq_dB) }}</td><td>{{ f.levels.night.hoursRecorded | number:'1.0-0' }} h</td></tr>
        </table>

        <p class="per__read" aria-live="polite">{{ reading() }}</p>
        <svg [attr.viewBox]="'0 0 ' + W + ' ' + H" role="img" [attr.aria-label]="('Lden of each day.' | t) + ' ' + reading()"
             (pointermove)="point($event)" (pointerdown)="point($event)" (pointerleave)="picked.set(null)">
          @for (g of plot().grid; track g.dB) {
            <line class="per__grid" [attr.x1]="LEFT" [attr.x2]="W" [attr.y1]="g.y" [attr.y2]="g.y"/>
            <text class="per__axis" [attr.x]="LEFT - 5" [attr.y]="g.y + 3" text-anchor="end">{{ g.dB }}</text>
          }
          @if (plot().who; as y) { <line class="per__who" [attr.x1]="LEFT" [attr.x2]="W" [attr.y1]="y" [attr.y2]="y"/><text class="per__axis" [attr.x]="W" [attr.y]="y - 3" text-anchor="end">{{ 'WHO' | t }}</text> }
          <path class="per__line" [attr.d]="plot().path"/>
          @for (p of plot().points; track p.day.date) {
            <circle class="per__dot" [class.is-picked]="picked()?.date === p.day.date" [attr.cx]="p.x" [attr.cy]="p.y" [attr.r]="picked()?.date === p.day.date ? 5 : plot().r"/>
          }
          <text class="per__axis" [attr.x]="LEFT" [attr.y]="H - 2">{{ short(plot().first) }}</text>
          <text class="per__axis" [attr.x]="W" [attr.y]="H - 2" text-anchor="end">{{ short(plot().last) }}</text>
        </svg>
        <p class="per__note">{{ 'WHO recommendation for aircraft noise: under {0} dB(A) Lden, and {1} dB(A) at night. It is not a legal limit.' | t:WHO.lden:WHO.lnight }}</p>
        <details><summary>{{ 'Table of the days' | t }}</summary>
          <div class="per__days"><table class="per__table">
            <tr><th>{{ 'Day' | t }}</th><th>Lden</th><th [title]="'Above {0} dB(A)' | t:passLevel">{{ 'Passes' | t }}</th><th [title]="'Share of the day with traffic data' | t">{{ 'Data' | t }}</th></tr>
            @for (d of latestFirst(); track d.date) {
              <tr><td>{{ short(d.date) }}</td><td>{{ level(d.lden_dB) }}</td><td>{{ d.passCount }}</td><td>{{ d.recorded * 100 | number:'1.0-0' }} %</td></tr>
            }
          </table></div>
        </details>
        <p class="per__note">{{ '{0} aircraft passes above {1} dB(A). Virtual station: aircraft noise computed, not measured.' | t:(f.levels.passCount | number):passLevel }} {{ f.levels.partial ? ('The official Lden is that of a whole year.' | t) : '' }}</p>
      }
    } @else {
      <p class="per__note" aria-live="polite">{{ 'Loading…' | t }}</p>
    }
  `,
  styles: [`
    :host { display: grid; gap: 0.55rem; color: var(--np-ink); font-size: 0.72rem; }
    .per__choice { display: flex; padding: 2px; background: var(--np-sunk); border-radius: 7px;
      button { flex: 1; min-height: 26px; font-family: inherit; font-size: 0.7rem; font-weight: 600; color: var(--np-soft); background: none; border: 0; border-radius: 5px; cursor: pointer;
        &[aria-pressed='true'] { color: var(--np-strong); background: var(--np-on); }
        &:focus-visible { outline: 2px solid var(--np-link); } } }
    .per__lden { display: flex; align-items: center; gap: 0.7rem; line-height: 1.5; color: var(--np-mid); b { font-size: 1.9rem; font-weight: 800; line-height: 1; color: var(--np-strong); } }
    .per__table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums;
      th { font-weight: 600; color: var(--np-soft); }
      th, td { padding: 0.18rem 0.3rem 0.18rem 0; text-align: right; border-bottom: 1px solid var(--np-track); }
      th:first-child, td:first-child { text-align: left; } }
    .per__read { margin: 0; font-weight: 600; color: var(--np-mid); }
    svg { display: block; width: 100%; touch-action: pan-y; cursor: crosshair; }
    .per__grid { stroke: var(--np-track); }
    .per__who { stroke: var(--np-moment); stroke-dasharray: 4 3; }
    .per__axis { font-size: 9px; fill: var(--np-soft); }
    .per__line { fill: none; stroke: var(--np-data); stroke-width: 1.5; stroke-linejoin: round; }
    .per__dot { fill: var(--np-data); stroke: var(--np-bg); stroke-width: 1.5; &.is-picked { fill: var(--np-moment); } }
    .per__note { margin: 0; font-size: 0.68rem; line-height: 1.4; color: var(--np-soft); }
    .per__days { max-height: 130px; overflow-y: auto; scrollbar-width: thin; }
    summary { cursor: pointer; color: var(--np-link); font-weight: 600; }
    .per__retry { padding: 0.2rem 0.6rem; color: inherit; background: var(--np-btn); border: 1px solid var(--np-edge); border-radius: 6px; cursor: pointer; }
  `],
})
export class NoisePeriodComponent implements OnInit, OnDestroy {
  @Input({ required: true }) pointId!: string;
  /** The private points are not computed in advance. */
  @Input() isPublic = true;
  /** From which level this station counts a pass. */
  @Input() passLevel = 45;

  private readonly api = inject(ApiService);
  private asked?: Subscription;

  readonly W = W; readonly H = H; readonly LEFT = LEFT; readonly WHO = WHO;
  readonly choices = [{ days: 7, name: tr('{0} days', 7) }, { days: 30, name: tr('{0} days', 30) }, { days: 365, name: tr('1 year') }];
  readonly days   = signal(30);
  readonly found  = signal<PeriodNoise | null>(null);
  readonly failed = signal(false);
  readonly picked = signal<DayLevel | null>(null);
  readonly latestFirst = computed(() => [...this.found()!.days].reverse());

  readonly plot = computed(() => {
    const all    = this.found()!.days, heard = all.filter(d => d.lden_dB !== null);
    const levels = heard.map(d => d.lden_dB!);
    const low    = Math.floor((Math.min(...levels, 100) - 1) / 5) * 5, high = Math.max(low + 10, Math.ceil((Math.max(...levels, 0) + 1) / 5) * 5);
    const first  = all[0].date, last = all[all.length - 1].date;
    const span   = Math.max(1, dayOf(last) - dayOf(first));
    const y      = (dB: number) => TOP + (H - BOTTOM - TOP) * (1 - (dB - low) / (high - low));
    const r      = heard.length > 60 ? 1.5 : 3.5;
    const points = heard.map(day => ({ day, x: LEFT + 6 + (W - LEFT - 12) * (dayOf(day.date) - dayOf(first)) / span, y: y(day.lden_dB!) }));
    const step   = high - low > 20 ? 10 : 5;
    const grid: { dB: number; y: number }[] = [];
    if (heard.length > 0) for (let dB = low; dB <= high; dB += step) grid.push({ dB, y: y(dB) });
    // A day that is not known cuts the line.
    const path   = points.map((p, i) => `${i > 0 && dayOf(p.day.date) - dayOf(points[i - 1].day.date) === 1 ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('');
    // Only when it is in the picture: most stations are far above it.
    const who    = heard.length > 0 && low <= WHO.lden && high >= WHO.lden ? y(WHO.lden) : null;
    return { points, path, grid, first, last, r, who };
  });

  readonly reading = computed(() => {
    const d = this.picked();
    return d ? tr('{0}: Lden {1} dB(A), {2} passes', short(d.date), this.level(d.lden_dB), d.passCount) : tr('Lden of each day, dB(A)');
  });

  readonly short = short;

  ngOnInit(): void { this.load(this.days()); }
  ngOnDestroy(): void { this.asked?.unsubscribe(); }

  load(days: number): void {
    this.days.set(days);
    if (!this.isPublic) return;
    this.failed.set(false);
    this.picked.set(null);
    this.asked?.unsubscribe();
    this.asked = this.api.getHistoryPointLevels(this.pointId, days).subscribe({
      next:  found => this.found.set(found),
      error: ()    => this.failed.set(true),
    });
  }

  point(event: PointerEvent): void {
    const box = (event.currentTarget as SVGElement).getBoundingClientRect();
    const x   = (event.clientX - box.left) / box.width * W;
    this.picked.set(this.plot().points.reduce<{ day: DayLevel; x: number } | null>(
      (best, p) => best && Math.abs(best.x - x) <= Math.abs(p.x - x) ? best : p, null)?.day ?? null);
  }

  level(dB: number | null): string { return dB === null ? '–' : tenth(dB); }
}

const dayOf = (date: string): number => Math.round(Date.parse(date + 'T00:00:00Z') / DAY_MS);

function short(date: string): string {
  return new Date(date + 'T00:00:00Z').toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

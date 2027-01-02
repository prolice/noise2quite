import { ChangeDetectionStrategy, Component, Input, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { Subscription } from 'rxjs';
import { NoisePass, StationNights } from '../../../../core/models/geo-json.models';
import { ApiService } from '../../../../core/services/api.service';
import { HelpComponent } from '../../../../core/help/help.component';
import { tenth, TextPipe, tr } from '../../../../core/i18n/i18n';
import { airportTime, dayLabel } from '../../services/airport-time';
import { ReplayService } from '../../services/replay.service';
import { TrackHistoryService } from '../../services/track-history.service';

const W = 320, H = 92, TOP = 8, BOTTOM = 16;
/** Levels drawn: a pass at the lowest one still has a small line. */
const LOW_DB = 35, HIGH_DB = 90;
/** Under this share of data, the night is not complete. */
const ENOUGH = 0.9;

/** One night at a station, from 23:00 to 07:00: who was heard, and the longest time without anybody. Colours come from the popup. */
@Component({
  selector: 'app-noise-night',
  standalone: true,
  imports: [DecimalPipe, HelpComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failed()) {
      <p class="nig__note">{{ 'The night could not be loaded.' | t }} <button type="button" class="nig__retry" (click)="load(asked)">{{ 'Retry' | t }}</button></p>
    } @else if (found(); as f) {
      @if (f.night; as n) {
        <div class="nig__head">
          @if (f.nights.length > 1) {
            <button type="button" [disabled]="!before()" (click)="load(before()!)" [attr.aria-label]="'The night before' | t" [title]="'The night before' | t">‹</button>
          }
          <p aria-live="polite"><small>{{ (n.evening === f.nights[0] ? 'Last complete night' : 'Night') | t }}</small><b>{{ name() }}</b></p>
          @if (f.nights.length > 1) {
            <button type="button" [disabled]="!after()" (click)="load(after()!)" [attr.aria-label]="'The night after' | t" [title]="'The night after' | t">›</button>
          }
          <app-help topic="night"/>
        </div>

        @if (n.recorded < ENOUGH) {
          <p class="nig__warn">⚠ {{ 'Traffic data for {0} % of this night only: aircraft are missing.' | t:percent(n.recorded) }}</p>
        }
        <p class="nig__say">{{ sentence() }}</p>

        <svg [attr.viewBox]="'0 0 ' + W + ' ' + H" role="img" [attr.aria-label]="sentence()">
          <defs><pattern id="nig-gap" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line class="nig__hatch" x1="0" y1="0" x2="0" y2="6"/></pattern></defs>
          @if (n.calm; as c) { <rect class="nig__calm" [attr.x]="x(c.fromUtc)" [attr.width]="x(c.toUtc) - x(c.fromUtc)" [attr.y]="TOP" [attr.height]="H - BOTTOM - TOP"/> }
          @for (g of n.gaps; track g.fromUtc) { <rect fill="url(#nig-gap)" [attr.x]="x(g.fromUtc)" [attr.width]="x(g.toUtc) - x(g.fromUtc)" [attr.y]="TOP" [attr.height]="H - BOTTOM - TOP"/> }
          @for (p of n.passes; track p.startUtc + p.icao24) {
            <line class="nig__pass" [class.is-listed]="p.lmax_dB >= from()" [attr.x1]="x(utc(p))" [attr.x2]="x(utc(p))" [attr.y1]="H - BOTTOM" [attr.y2]="y(p.lmax_dB)"/>
          }
          <line class="nig__base" x1="0" [attr.x2]="W" [attr.y1]="H - BOTTOM" [attr.y2]="H - BOTTOM"/>
          @for (h of hours(); track h.utc) { <text class="nig__axis" [attr.x]="x(h.utc)" [attr.y]="H - 4" [attr.text-anchor]="h.anchor">{{ h.name }}</text> }
        </svg>

        <table class="nig__table">
          <tr><th>{{ 'Reaching' | t }}</th><th>{{ 'Passes' | t }}</th><th>{{ 'Minutes' | t }}</th></tr>
          @for (a of n.above; track a.level_dB) {
            <tr><td>{{ a.level_dB }} dB(A)</td><td [title]="a.passes === null ? ('This station counts louder aircraft only.' | t) : ''">{{ a.passes ?? '–' }}</td><td>{{ a.minutes | number:'1.1-1' }}</td></tr>
          }
          <tr><td>{{ 'Mean level of the night' | t }}</td><td colspan="2">{{ level(n.leq_dB) }} dB(A)</td></tr>
          <tr><td>{{ 'Hours without any aircraft' | t }}</td><td colspan="2">{{ n.quietHours }}</td></tr>
        </table>

        @if (n.passes.length > 0) {
          <div class="nig__choice" role="group" [attr.aria-label]="'Aircraft listed' | t">
            @for (c of choices(); track c) {
              <button type="button" [attr.aria-pressed]="from() === c" (click)="from.set(c)">≥ {{ c }} dB(A)</button>
            }
          </div>
          <p class="nig__note" aria-live="polite">{{ '{0} of {1} passes' | t:listed().length:n.passes.length }}</p>
          @if (listed().length > 0) {
            <div class="nig__list"><table class="nig__table">
              <tr><th>{{ 'Time' | t }}</th><th>{{ 'Flight' | t }}</th><th [title]="'Loudest second' | t">LAmax</th><th>km</th></tr>
              @for (p of listed(); track p.startUtc + p.icao24) {
                <tr><td>@if (playable(p)) { <button type="button" class="nig__go" [title]="'Show in the replay' | t" (click)="replay.seek(start(p))">{{ time(utc(p)) }}</button> } @else { {{ time(utc(p)) }} }</td>
                    <td>{{ p.callsign || p.icao24.toUpperCase() }}</td><td>{{ level(p.lmax_dB) }}</td><td>{{ p.distance_m / 1000 | number:'1.1-1' }}</td></tr>
              }
            </table></div>
          }
        }
        <p class="nig__note">{{ 'Calculated, not measured, outdoors, for the aircraft inside the listening cone. Other noises are not known: without aircraft does not mean silent.' | t }}</p>
      } @else {
        <p class="nig__note">{{ 'No complete night to show yet. The flights of a night are saved during the night after.' | t }}</p>
      }
    } @else {
      <p class="nig__note" aria-live="polite">{{ 'Loading…' | t }}</p>
    }
  `,
  styles: [`
    :host { display: grid; gap: 0.55rem; color: var(--np-ink); font-size: 0.72rem; }
    p { margin: 0; }
    button { font: inherit; color: inherit; cursor: pointer; &:focus-visible { outline: 2px solid var(--np-link); } }
    .nig__head { display: flex; align-items: center; gap: 0.4rem;
      p { flex: 1; text-align: center; line-height: 1.35; }
      small { display: block; font-size: 0.66rem; color: var(--np-soft); }
      b { font-size: 0.85rem; color: var(--np-strong); }
      > button { width: 30px; height: 30px; font-size: 1rem; background: var(--np-btn); border: 1px solid var(--np-edge); border-radius: 6px; &:disabled { opacity: 0.35; cursor: default; } } }
    .nig__say { font-size: 0.8rem; line-height: 1.5; color: var(--np-strong); }
    .nig__warn { font-weight: 600; line-height: 1.4; }
    svg { display: block; width: 100%; }
    .nig__calm { fill: var(--np-link); opacity: 0.14; }
    .nig__hatch { stroke: var(--np-soft); stroke-width: 2; opacity: 0.6; }
    .nig__pass { stroke: var(--np-soft); stroke-width: 2; opacity: 0.6; &.is-listed { stroke: var(--np-data); opacity: 1; } }
    .nig__base { stroke: var(--np-edge); }
    .nig__axis { font-size: 9px; fill: var(--np-soft); }
    .nig__table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums;
      th { font-weight: 600; color: var(--np-soft); }
      th, td { padding: 0.18rem 0.3rem 0.18rem 0; text-align: right; border-bottom: 1px solid var(--np-track); }
      th:first-child, td:first-child { text-align: left; } }
    .nig__choice { display: flex; padding: 2px; background: var(--np-sunk); border-radius: 7px;
      button { flex: 1; min-height: 26px; font-size: 0.68rem; font-weight: 600; color: var(--np-soft); background: none; border: 0; border-radius: 5px;
        &[aria-pressed='true'] { color: var(--np-strong); background: var(--np-on); } } }
    .nig__list { max-height: 150px; overflow-y: auto; scrollbar-width: thin; }
    .nig__go { padding: 0; color: var(--np-link); text-decoration: underline; background: none; border: 0; }
    .nig__note { font-size: 0.68rem; line-height: 1.4; color: var(--np-soft); }
    .nig__retry { padding: 0.2rem 0.6rem; background: var(--np-btn); border: 1px solid var(--np-edge); border-radius: 6px; }
  `],
})
export class NoiseNightComponent implements OnInit, OnDestroy {
  @Input({ required: true }) pointId!: string;
  /** Of the airport. */
  @Input() timezone = 'UTC';
  /** From which level this station counts a pass. */
  @Input() passLevel = 45;
  /** The map plays a past period: a pass inside it can be shown there. */
  @Input() inReplay = false;

  private readonly api     = inject(ApiService);
  private readonly history = inject(TrackHistoryService);
  readonly replay          = inject(ReplayService);
  private sub?: Subscription;

  readonly W = W; readonly H = H; readonly TOP = TOP; readonly BOTTOM = BOTTOM; readonly ENOUGH = ENOUGH;
  readonly found  = signal<StationNights | null>(null);
  readonly failed = signal(false);
  /** The passes listed reach this level. */
  readonly from   = signal(60);
  /** The evening asked; the last night without it. */
  asked?: string;

  private readonly night  = computed(() => this.found()!.night!);
  private readonly place  = computed(() => this.found()!.nights.indexOf(this.night().evening));
  /** The last night is the first of the list. */
  readonly before = computed(() => this.found()!.nights[this.place() + 1]);
  readonly after  = computed(() => this.found()!.nights[this.place() - 1]);
  readonly listed = computed(() => this.night().passes.filter(p => p.lmax_dB >= this.from()));
  readonly choices = computed(() => [this.passLevel, 60, 65, 70].filter((c, i) => i === 0 || c > this.passLevel));

  readonly name = computed(() => `${dayLabel(this.night().evening)} → ${dayLabel(nextDay(this.night().evening))}`);

  readonly sentence = computed(() => {
    const n = this.night(), top = n.passes.reduce<NoisePass | null>((best, p) => best && best.lmax_dB >= p.lmax_dB ? best : p, null);
    const heard = top ? tr('Aircraft passes above {0} dB(A): {1}. The loudest: {2} dB(A) at {3}.', this.passLevel, n.passes.length, this.level(top.lmax_dB), this.time(this.utc(top)))
      : tr('No aircraft above {0} dB(A).', this.passLevel);
    return n.calm ? `${heard} ${tr('Longest time without aircraft: {0}, from {1} to {2}.', duration(n.calm.toUtc - n.calm.fromUtc), this.time(n.calm.fromUtc), this.time(n.calm.toUtc))}` : heard;
  });

  /** Every second hour, and the two ends. */
  readonly hours = computed(() => {
    const n = this.night(), all = [];
    for (let utc = n.fromUtc; utc <= n.toUtc; utc += 3600)
      if (utc === n.fromUtc || utc === n.toUtc || ((utc - n.fromUtc) % 7200 === 0 && n.toUtc - utc > 3600))
        all.push({ utc, name: this.time(utc), anchor: utc === n.fromUtc ? 'start' : utc === n.toUtc ? 'end' : 'middle' });
    return all;
  });

  ngOnInit(): void {
    this.from.set(Math.max(60, this.passLevel));
    this.load();
  }
  ngOnDestroy(): void { this.sub?.unsubscribe(); }

  load(evening?: string): void {
    this.asked = evening;
    this.failed.set(false);
    this.sub?.unsubscribe();
    this.sub = this.api.getHistoryPointNight(this.pointId, evening).subscribe({
      next:  found => this.found.set(found),
      error: ()    => this.failed.set(true),
    });
  }

  x(utc: number): number { const n = this.night(); return Math.round((utc - n.fromUtc) / (n.toUtc - n.fromUtc) * W * 10) / 10; }
  y(dB: number): number  { return TOP + (H - BOTTOM - TOP) * (1 - (Math.min(HIGH_DB, Math.max(LOW_DB, dB)) - LOW_DB) / (HIGH_DB - LOW_DB)); }

  utc(p: NoisePass): number   { return Date.parse(p.loudestUtc) / 1000; }
  start(p: NoisePass): number { return Date.parse(p.startUtc) / 1000; }
  time(utc: number): string   { return airportTime(utc, this.timezone); }
  level(dB: number | null): string { return dB === null ? '–' : tenth(dB); }
  /** Never rounded up to a whole night. */
  percent(share: number): number { return Math.floor(share * 100); }

  /** The replay shown has this moment. */
  playable(p: NoisePass): boolean {
    const range = this.inReplay ? this.history.range() : null, utc = this.start(p);
    return !!range && utc >= range.from && utc < range.to;
  }
}

const nextDay = (date: string): string => new Date(Date.parse(date + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10);

/** "3 h 10", "45 min". */
function duration(seconds: number): string {
  const minutes = Math.floor(seconds / 60), rest = minutes % 60;
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${rest ? ' ' + String(rest).padStart(2, '0') : ''}`;
}

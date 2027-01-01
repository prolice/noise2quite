import { ChangeDetectionStrategy, Component, Input, computed, effect, inject, signal } from '@angular/core';
import { catchError, of } from 'rxjs';
import { RouteAccessService } from '../../../../core/services/route-access.service';
import { TextPipe, locale, tr } from '../../../../core/i18n/i18n';
import { RouteCheckFlight } from '../../../../core/models/route-check.models';
import { ApiService } from '../../../../core/services/api.service';
import { landReturnText } from '../../services/land-return';

/**
 * The published route a past flight is taken to have flown, with how near it stayed and how sure that is.
 * Shows nothing, and asks nothing, on the live map or for an account that has not handed in the official charts.
 */
@Component({
  selector: 'app-detected-route',
  standalone: true,
  imports: [TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (check(); as c) {
      @if (c.assignment; as a) {
        <div class="dr" [attr.data-verdict]="c.verdict">
          <div class="dr__head">{{ 'Detected route' | t }}</div>
          <div class="dr__route"><b>{{ a.route }}</b>@if (a.same.length) { <span>{{ 'or {0}' | t:a.same.join(', ') }}</span> }<em>{{ 'Runway' | t }} {{ a.runway }}</em></div>
          @if (a.share != null) { <div class="dr__value"><b>{{ 'Inside its corridor for {0} % of the miles compared' | t:percent(a.share) }}</b></div> }
          <div class="dr__bar" aria-hidden="true"><i [style.width.%]="(a.share ?? a.confidence) * 100"></i></div>
          <div class="dr__value">{{ '{0} NM from its axis on average' | t:figure(a.offsetNm) }}</div>
          <div class="dr__value">{{ 'Confidence {0} %' | t:percent(a.confidence) }} · {{ level() }}</div>
          <div class="dr__verdict">{{ verdict() }}</div>
          <div class="dr__note">{{ 'Deduced from the track: the clearance given to the crew is not public.' | t }}</div>
        </div>
      } @else if (c.reason === 'off-routes') {
        <div class="dr" data-verdict="NoRoute">
          <div class="dr__head">{{ 'Detected route' | t }}</div>
          <div class="dr__verdict">∅ {{ 'Flew none of the published routes' | t }}</div>
        </div>
      }
      @if (c.landReturn; as r) {
        <div class="dr" [attr.data-verdict]="r.status === 'Below' ? 'Deviated' : r.status === 'Unknown' ? 'NotAssessable' : 'Followed'">
          <div class="dr__head">{{ 'Back over land' | t }}</div>
          <div class="dr__value">{{ r.status === 'Below' ? '▲' : r.status === 'Unknown' ? '◌' : '✓' }} {{ landReturnText(r) }}</div>
        </div>
      }
    }
  `,
  styles: [`
    :host { display: block; }
    .dr { margin: .35rem .85rem .5rem; padding: .5rem .65rem; border: 1px solid #dbe5f4; border-left: 4px solid #257de0; border-radius: 8px; background: #f7faff; color: #0f172a; display: grid; gap: .22rem; }
    .dr[data-verdict='Deviated'] { border-left-color: #f47230; }
    .dr[data-verdict='NotAssessable'], .dr[data-verdict='NoRoute'] { border-left-color: #94a3b8; }
    .dr__head { font-size: .6rem; font-weight: 700; text-transform: uppercase; letter-spacing: .08em; color: #526077; }
    .dr__route { display: flex; flex-wrap: wrap; align-items: baseline; gap: .15rem .4rem; font-size: .7rem; color: #526077; }
    .dr__route b { font-family: 'Cascadia Code', 'Fira Code', monospace; font-size: .95rem; color: #0c4a6e; }
    .dr__route em { margin-left: auto; padding: .02rem .35rem; border-radius: 4px; background: #e0f2fe; color: #0c4a6e; font-style: normal; font-weight: 700; font-size: .62rem; }
    .dr__value { font-size: .7rem; font-variant-numeric: tabular-nums; }
    .dr__bar { height: 5px; border-radius: 99px; background: #dbe5f4; overflow: hidden; }
    .dr__bar i { display: block; height: 100%; border-radius: inherit; background: #257de0; }
    .dr__verdict { font-size: .74rem; font-weight: 700; }
    .dr__note { font-size: .62rem; line-height: 1.35; color: #526077; }
  `],
})
export class DetectedRouteComponent {
  private readonly api = inject(ApiService);
  private readonly access = inject(RouteAccessService);

  @Input({ required: true }) set icao24(value: string) { this.aircraft.set(value); }
  /** When the flight started (Unix seconds). Null on the live map: nothing is asked. */
  @Input() set start(value: number | null) { this.started.set(value); }
  private readonly aircraft = signal('');
  private readonly started = signal<number | null>(null);
  readonly check = signal<RouteCheckFlight | null>(null);
  readonly landReturnText = landReturnText;

  readonly level = computed(() => {
    const c = this.check()?.assignment?.confidence ?? 0;
    return c >= .6 ? tr('high') : c >= .3 ? tr('medium') : tr('low');
  });
  readonly verdict = computed(() => {
    const c = this.check();
    if (!c) return '';
    if (c.verdict === 'Followed') return `✓ ${tr('Route followed')}`;
    if (c.verdict !== 'Deviated') return `◌ ${tr('Could not be assessed: too few positions')}`;
    const kept = c.excursions.filter(e => e.kept), side = kept.filter(e => !e.vertical), worst = (side.length ? side : kept).reduce((a, b) => b.over > a.over ? b : a);
    return worst.vertical
      ? `▲ ${tr('Deviation observed in height: {0} ft, for {1} s', Math.round(worst.max).toLocaleString(locale()), Math.round(worst.seconds))}`
      : `▲ ${tr('Deviation observed: up to {0} NM from the axis, for {1} s', this.figure(worst.max), Math.round(worst.seconds))}`;
  });

  constructor() {
    effect(onCleanup => {
      const start = this.started(), icao24 = this.aircraft();
      this.check.set(null);
      if (start === null || !icao24 || !this.access.granted()) return;
      // Only for an account that handed in the official charts. Not found for an overflight: nothing is shown then.
      const asked = this.api.getRouteCheckOfFlight(icao24, start, false).pipe(catchError(() => of(null))).subscribe(c => this.check.set(c));
      onCleanup(() => asked.unsubscribe());
    });
  }

  figure(nm: number): string { return nm.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  percent(share: number): string { return Math.round(share * 100).toString(); }
}

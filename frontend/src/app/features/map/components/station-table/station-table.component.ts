import { ChangeDetectionStrategy, Component, Injectable, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { sampleTime } from 'rxjs';
import { HelpComponent } from '../../../../core/help/help.component';
import { TextPipe } from '../../../../core/i18n/i18n';
import { NOISE_COLOURS, NoiseCategory, noiseCategory } from '../../services/noise-level';
import { NoiseTickService } from '../../services/noise-tick.service';
import { StationLocatorService, stationSign } from '../../services/station-locator';

@Injectable({ providedIn: 'root' })
export class StationTable { readonly open = signal(false); }

/** One word for each colour of the map. */
export const LEVEL_WORDS: Record<NoiseCategory, string> = { quiet: 'Quiet', moderate: 'Moderate', loud: 'Loud', intense: 'Intense' };

/** What the map shows, for those who cannot see it or would rather read: each station with its level in figures and in words. */
@Component({
  selector: 'app-station-table',
  standalone: true,
  imports: [HelpComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-labelledby="st-title">
      <header class="st__head"><h2 id="st-title">{{ 'Levels at the stations' | t }}</h2><app-help topic="table"/>
        <button type="button" (click)="table.open.set(false)" [attr.aria-label]="'Close this window' | t" [title]="'Close' | t">✕</button></header>
      <div class="st__body" tabindex="0" role="region" aria-labelledby="st-title">
        <table>
          <caption>{{ 'Calculated for the moment shown on the map. A dash: no aircraft heard, or no data.' | t }}</caption>
          <thead><tr>
            <th scope="col" [attr.aria-sort]="byLevel() ? 'none' : 'ascending'"><button type="button" (click)="byLevel.set(false)">{{ 'Station' | t }}{{ byLevel() ? '' : ' ▴' }}</button></th>
            <th scope="col" [attr.aria-sort]="byLevel() ? 'descending' : 'none'"><button type="button" (click)="byLevel.set(true)">dB(A){{ byLevel() ? ' ▾' : '' }}</button></th>
            <th scope="col">{{ 'Aircraft heard' | t }}</th><th scope="col"><span class="hidden">{{ 'Map' | t }}</span></th>
          </tr></thead>
          <tbody>
            @for (r of rows(); track r.id) {
              <tr><th scope="row">@if (r.sign.id) { <b>{{ r.sign.id }}</b> } {{ r.sign.name }}</th>
                <td>@if (r.level !== null) { <i [style.background]="r.colour" aria-hidden="true"></i><b>{{ r.level }}</b> <small>{{ r.word | t }}</small> } @else { – }</td>
                <td>{{ r.level === null ? '–' : r.aircraft }}</td>
                <td><button type="button" (click)="locator.locate(r.id)" [title]="'Show {0} on the map' | t:r.sign.name" [attr.aria-label]="'Show {0} on the map' | t:r.sign.name">🎯</button></td></tr>
            } @empty { <tr><td colspan="4">{{ 'No noise station at this airport.' | t }}</td></tr> }
          </tbody>
        </table>
      </div>
    </section>`,
  styles: `
    :host { position: absolute; z-index: var(--z-window); top: 58px; left: 50%; width: min(440px, calc(100% - 20px)); max-height: calc(100% - 100px - var(--replay-h, 0px)); margin-left: max(-220px, -50% + 10px); display: flex;
      font: .8rem/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #1f2937; cursor: default; }
    section { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: hidden; background: #fff; border-radius: 12px; box-shadow: 0 10px 28px rgba(0, 0, 0, .22); }
    header { display: flex; align-items: center; min-height: 44px; padding: 0 .7rem; color: #fff; background: linear-gradient(135deg, #1e3a8a, #1d4ed8); }
    h2 { flex: 1; margin: 0; font-size: .86rem; }
    header button { width: 30px; height: 30px; color: #fff; background: rgba(255, 255, 255, .15); border: 1px solid rgba(255, 255, 255, .25); border-radius: 5px; }
    button { font: inherit; color: inherit; cursor: pointer; } button:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 1px; } header button:focus-visible { outline-color: #fff; }
    .st__body { overflow: auto; padding: 0 .7rem .6rem; }
    table { width: 100%; border-collapse: collapse; }
    caption { padding: .5rem 0; text-align: left; color: #475569; }
    thead th { position: sticky; top: 0; padding: .3rem .4rem .3rem 0; background: #fff; text-align: left; color: #475569; box-shadow: 0 1px #cbd5e1; }
    thead button { min-height: 28px; padding: 0; border: 0; background: none; font-weight: 700; }
    tbody th { font-weight: 400; text-align: left; } tbody :is(th, td) { padding: .25rem .4rem .25rem 0; border-bottom: 1px solid #e2e8f0; font-variant-numeric: tabular-nums; }
    td i { display: inline-block; width: 11px; height: 11px; margin-right: .4rem; border-radius: 3px; } td { white-space: nowrap; } td small { margin-left: .3rem; color: #475569; }
    td button { width: 30px; height: 28px; border: 1px solid #cbd5e1; border-radius: 6px; background: #f8fafc; }
    .hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }`,
})
export class StationTableComponent {
  readonly table   = inject(StationTable);
  readonly locator = inject(StationLocatorService);
  private readonly noise = inject(NoiseTickService);
  private readonly now   = toSignal(this.noise.data$.pipe(sampleTime(1_000)), { initialValue: this.noise.snapshot });

  readonly byLevel = signal(false);
  readonly rows = computed(() => {
    const rows = this.locator.stations().map(s => {
      const item = this.now().get(s.id), level = item?.hasData ? Math.round(item.lpTotal_dB) : null, kind = noiseCategory(item?.lpTotal_dB ?? 0);
      return { id: s.id, sign: stationSign(s), level, word: LEVEL_WORDS[kind], colour: NOISE_COLOURS[kind], aircraft: item?.aircraftCount ?? 0 };
    });
    return this.byLevel() ? rows.sort((a, b) => (b.level ?? -1) - (a.level ?? -1)) : rows;
  });
}

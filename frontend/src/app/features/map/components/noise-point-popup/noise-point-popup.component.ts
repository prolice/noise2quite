import {
  Component, Input, OnInit, OnDestroy, computed, signal, ChangeDetectionStrategy,
  inject, ChangeDetectorRef, Output, EventEmitter
} from '@angular/core';
import { CommonModule, DecimalPipe, DatePipe } from '@angular/common';
import { Observable, Subscription, map } from 'rxjs';
import { PointProperties, NoiseIndicators, NoisePass, AircraftNoiseContribution, PointNoiseLiveItem } from '../../../../core/models/geo-json.models';
import { ListeningConeComponent } from '../listening-cone/listening-cone';
import { ThemeService } from '../../../../core/theme.service';
import { NoiseChartComponent } from '../noise-chart/noise-chart.component';
import { NoiseDialComponent } from '../noise-dial/noise-dial.component';
import { NoiseReportComponent } from '../noise-report/noise-report.component';
import { NoiseNightComponent } from '../noise-night/noise-night.component';
import { NoisePeriodComponent } from '../noise-period/noise-period.component';
import { ReportStation } from '../../report/noise-report';
import { airportClock } from '../../services/airport-time';
import { DEFAULT_SETTINGS } from '../../../../core/models/station.models';
import { NoiseSeries, Window, endOf, inside, liveSeries, pastSeries, summary } from '../../services/noise-series';
import { NoiseTickService } from '../../services/noise-tick.service';
import { noiseCategory } from '../../services/noise-level';
import { ApiService } from '../../../../core/services/api.service';
import { HelpComponent } from '../../../../core/help/help.component';
import { tenth, TextPipe, tr } from '../../../../core/i18n/i18n';

/** The server keeps the last 24 hours of Live in steps of 10 seconds. */
const LIVE_STEP_S = 10;

function categoryLabel(cat: string): string {
  return { quiet: 'Quiet', moderate: 'Moderate', loud: 'Loud', intense: 'Intense' }[cat] ?? cat;
}

// Gauge bar: 20–120 dB range (acoustic model outputs can be > 90 dB for close overflight)
function barPct(lp: number): number {
  return Math.min(100, Math.max(0, ((lp - 20) / 100) * 100));
}

@Component({
  selector: 'app-noise-point-popup',
  standalone: true,
  imports: [CommonModule, DecimalPipe, DatePipe, ListeningConeComponent, NoiseChartComponent, NoiseDialComponent, NoiseReportComponent, NoisePeriodComponent, NoiseNightComponent, HelpComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="npp" [class.npp--dark]="theme.theme() === 'dark'" [class.npp--compact]="compact()" [class.npp--wide]="!compact() && live && activeTab() === 'history'">

      <!-- ══ COMPACT (lite) VIEW ══════════════════════════════════════════ -->
      @if (compact()) {
        <div class="npp__compact">
          <span class="npp__compact-icon">📡</span>
          <div class="npp__compact-info">
            <span class="npp__compact-name">{{ point.name }}</span>
            @if (liveLp() !== null) {
              <span class="npp__compact-db" [class]="'npp__compact-db--' + category(liveLp()!)">
                {{ liveLp()! | number:'1.1-1' }}&thinsp;dB(A)
              </span>
            }
          </div>
          @if (pinnable) {
            <button class="npp__compact-expand" (click)="pinRequested.emit()" [attr.aria-pressed]="pinned()"
                    [title]="(pinned() ? 'Unpin' : 'Pin: keep this window here') | t" [attr.aria-label]="(pinned() ? 'Unpin' : 'Pin this window') | t">📌</button>
          }
          <button class="npp__compact-expand" (click)="compact.set(false)" [title]="'Expand popup' | t">⤢</button>
          <button class="npp__compact-close"  (click)="closeRequested.emit()" [title]="'Close popup' | t">✕</button>
        </div>
      }

      <!-- ══ FULL VIEW ═════════════════════════════════════════════════════ -->
      @if (!compact()) {

      <!-- ── Header ──────────────────────────────────────────────────────── -->
      <div class="npp__header">
        <div class="npp__header-left">
          <span class="npp__icon">📡</span>
          <div class="npp__title-block">
            <span class="npp__name">{{ point.name }}</span>
            <span class="npp__id">{{ (point.isTemporary ? '⏳ Private, until you sign out' : point.isPublic === false ? '🔒 Private point' : point.id) | t }}</span>
          </div>
        </div>
        <div class="npp__header-right">
          <app-help topic="station"/>
          <div class="npp__radius-badge" [title]="'Listening cone: angle from the vertical, and length' | t">
            {{ point.coneHalfAngleDeg }}° · {{ level(point.influenceRadiusKm) }} km
          </div>
          @if (pinnable) {
            <button class="npp__collapse-btn" (click)="pinRequested.emit()" [attr.aria-pressed]="pinned()"
                    [title]="(pinned() ? 'Unpin' : 'Pin: keep this window here') | t" [attr.aria-label]="(pinned() ? 'Unpin' : 'Pin this window') | t">📌</button>
          }
          <!-- Collapse to compact mode -->
          <button class="npp__collapse-btn" (click)="compact.set(true)" [title]="'Collapse popup' | t" [attr.aria-label]="'Collapse popup' | t">⤡</button>
          <button class="npp__collapse-btn" (click)="theme.toggle()" [title]="(theme.theme() === 'dark' ? 'Light window' : 'Dark window') | t"
                  [attr.aria-label]="(theme.theme() === 'dark' ? 'Light window' : 'Dark window') | t">{{ theme.theme() === 'dark' ? '☀' : '☾' }}</button>
          <button class="npp__collapse-btn" (click)="closeRequested.emit()" [title]="'Close popup' | t" [attr.aria-label]="'Close popup' | t">✕</button>
        </div>
      </div>

      @if (!live) {
        <div class="npp__body">
          <div class="npp__empty"><span>{{ 'Noise levels are shown in Live and in Replay.' | t }}</span></div>
          <app-listening-cone class="npp__cone" [halfAngleDeg]="point.coneHalfAngleDeg" [lengthKm]="point.influenceRadiusKm"/>
        </div>
      } @else {
      <!-- ── Tab bar ─────────────────────────────────────────────────────── -->
      <div class="npp__tabs">
        <button class="npp__tab" [class.npp__tab--active]="activeTab() === 'noise'"
                (click)="activeTab.set('noise')">🔊 {{ 'Noise' | t }}</button>
        <button class="npp__tab" [class.npp__tab--active]="activeTab() === 'contrib'"
                (click)="onContribTab()">✈ {{ 'Aircraft' | t }}</button>
        <button class="npp__tab" [class.npp__tab--active]="activeTab() === 'history'"
                (click)="onHistoryTab()">📈 {{ 'History' | t }}</button>
        <button class="npp__tab" [class.npp__tab--active]="activeTab() === 'night'"
                (click)="activeTab.set('night')">🌙 {{ 'Night' | t }}</button>
        <button class="npp__tab" [class.npp__tab--active]="activeTab() === 'year'"
                (click)="onYearTab()">📊 Lden</button>
        <button class="npp__tab" [class.npp__tab--active]="activeTab() === 'report'"
                (click)="activeTab.set('report')">📄 {{ 'Report' | t }}</button>
      </div>

      <!-- ══ TAB 1: Noise level ═══════════════════════════════════════════ -->
      @if (activeTab() === 'noise') {
        <div class="npp__body">

          <!-- Live gauge – driven by 1-second NoiseTickService (exact visible positions) -->
          @if (liveLp() !== null) {
            @let displayLp = liveLp() ?? 0;
            <div class="npp__gauge-wrap">
              <!-- Live indicator -->
              <div class="npp__live-row">
                <span class="npp__live-dot npp__live-dot--active"></span>
                <span class="npp__live-label">{{ (past ? 'Replay' : 'Live · 1s') | t }}</span>
              </div>
              <div class="npp__gauge-value"
                   [class]="'npp__gauge-value--' + category(displayLp)">
                {{ displayLp | number:'1.1-1' }}
                <span class="npp__gauge-unit">dB(A)</span>
              </div>
              <div class="npp__gauge-bar-wrap">
                <div class="npp__gauge-bar"
                     [class]="'npp__gauge-bar--' + category(displayLp)"
                     [style.width.%]="barPct(displayLp)"></div>
              </div>
              <div class="npp__gauge-label"
                   [class]="'npp__gauge-label--' + category(displayLp)">
                {{ categoryLabel(category(displayLp)) }}
              </div>
            </div>

            <div class="npp__divider"></div>

            @if (liveItem(); as item) {
              <div class="npp__meta-grid">
                <span class="npp__meta-key">{{ 'Aircraft heard' | t }}</span>
                <span class="npp__meta-val">
                  <strong>{{ item.aircraftCount }}</strong>
                  @if (item.aircraftCount === 0) { <em class="npp__meta-muted"> {{ '(none)' | t }}</em> }
                </span>

                <span class="npp__meta-key">{{ 'Last computed' | t }}</span>
                <span class="npp__meta-val npp__meta-val--mono">
                  {{ item.capturedAtUtc | date:'HH:mm:ss' : 'UTC' }} UTC
                </span>

                <span class="npp__meta-key">{{ 'Listening cone' | t }}</span>
                <span class="npp__meta-val">{{ '{0}° from the vertical, {1} km' | t:point.coneHalfAngleDeg:level(point.influenceRadiusKm) }}</span>
              </div>
            }

          } @else if (loading()) {
            <div class="npp__skeleton"><div class="npp__skeleton-shine"></div></div>

          } @else {
            <div class="npp__empty">
              <span class="npp__empty-icon">🔕</span>
              @if (liveItem()) {
                <span>{{ 'No aircraft in the cone' | t }}</span>
              } @else {
                <span>{{ 'No measurement yet' | t }}</span>
                <span class="npp__empty-sub">{{ 'Waiting for traffic data…' | t }}</span>
              }
            </div>
          }
          <app-listening-cone class="npp__cone" [halfAngleDeg]="point.coneHalfAngleDeg" [lengthKm]="point.influenceRadiusKm"/>

        </div>
      }

      <!-- ══ TAB 2: Per-aircraft contributions ════════════════════════════ -->
      @if (activeTab() === 'contrib') {
        <div class="npp__body">
          @if (liveItem(); as item) {
            @if (item.hasData && item.contributions && item.contributions.length > 0) {
              <div class="npp__contrib-list">
                @for (c of sortedContribs(item.contributions); track c.icao24) {
                  <div class="npp__contrib-row">
                    <div class="npp__contrib-id">
                      <span class="npp__contrib-icao">{{ c.icao24.toUpperCase() }}</span>
                      @if (c.callsign) {
                        <span class="npp__contrib-cs">{{ c.callsign }}</span>
                      }
                    </div>
                    <div class="npp__contrib-bar-wrap">
                      <div class="npp__contrib-bar"
                           [class]="'npp__contrib-bar--' + category(c.lp_dB)"
                           [style.width.%]="barPct(c.lp_dB)"></div>
                    </div>
                    <span class="npp__contrib-val">{{ c.lp_dB | number:'1.1-1' }}</span>
                    <span class="npp__contrib-dist">{{ (c.distance_m / 1000) | number:'1.1-1' }} km</span>
                  </div>
                }
              </div>
            } @else {
              <!-- item exists but no aircraft in range -->
              <div class="npp__empty">
                <span class="npp__empty-icon">✈</span>
                <span>{{ 'No aircraft in the cone' | t }}</span>
                <span class="npp__empty-sub">{{ 'Listening cone: {0}° from the vertical, {1} km' | t:point.coneHalfAngleDeg:level(point.influenceRadiusKm) }}</span>
                <span class="npp__empty-sub">{{ (item.aircraftCount === 0 ? 'No airborne aircraft detected' : '{0} aircraft evaluated — all below noise threshold') | t:item.aircraftCount }}</span>
              </div>
            }
          } @else {
            <!-- liveItem is null — first tick hasn't arrived yet -->
            <div class="npp__skeleton"><div class="npp__skeleton-shine"></div></div>
          }
        </div>
      }

      <!-- ══ TAB 3: noise of the day, second by second ═══════════════════ -->
      @if (activeTab() === 'history') {
        <div class="npp__body">
          @if (historyLoading()) {
            <div class="npp__skeleton"><div class="npp__skeleton-shine"></div></div>
          } @else if (historyFailed()) {
            <div class="npp__empty">
              <span>{{ 'The noise could not be loaded.' | t }}</span>
              <button class="npp__retry" (click)="onHistoryTab()">{{ 'Retry' | t }}</button>
            </div>
          } @else if (series(); as s) {
            @let n = shownNoise();
            <div class="npp__hero">
              <app-noise-dial [series]="s" [timezone]="timezone" [view]="view()" [moment]="moment()" (pick)="show($event.from, $event.to)">
                @if (dayLevels(); as d) { <small>Lden</small><b>{{ level(d.lden_dB) }}</b><small>dB(A)</small> }
                @else { <small>LAeq</small><b>{{ level(wholeNoise().laeq) }}</b><small>{{ 'dB(A), 24 h' | t }}</small> }
              </app-noise-dial>
              <div class="npp__side">
                <p class="npp__shown" aria-live="polite">{{ shownPeriod() }}</p>
                <div class="npp__figures">
                  <div [title]="'Constant level with the same energy, silence included' | t"><small>LAeq</small><b>{{ level(n.laeq) }}</b></div>
                  <div [title]="'Loudest second' | t"><small>LAmax</small><b>{{ level(n.lamax) }}</b></div>
                  <div [title]="'Periods with aircraft heard; two aircraft at the same time count as one' | t"><small>{{ 'Events' | t }}</small><b>{{ n.events }}</b></div>
                  <div [title]="'Events that reach 70 dB(A)' | t"><small>N70</small><b>{{ n.n70 }}</b></div>
                </div>
                @if (dayLevels(); as d) {
                  <dl class="npp__periods">
                    @for (p of periodsOf(d); track p.name) {
                      <div><dt>{{ p.name }} <small>{{ p.hours }}</small></dt><dd class="npp__meter"><i [style.width.%]="barPct(p.leq ?? 0)"></i></dd><dd>{{ level(p.leq) }}</dd></div>
                    }
                  </dl>
                }
              </div>
            </div>

            <app-noise-chart [series]="s" [timezone]="timezone" [passes]="dayLevels()?.passes ?? []" [moment]="moment()" [(view)]="view"/>

            @if (dayLevels(); as d) {
              @if (d.passes.length > 0) {
                <div class="npp__passes-bar">
                  <h4 class="npp__passes-title">{{ '{0} aircraft passes above {1} dB(A)' | t:d.passes.length:passLevel }}</h4>
                  <div role="group" [attr.aria-label]="'Order of the passes' | t">
                    <button type="button" [attr.aria-pressed]="!loudestFirst()" (click)="loudestFirst.set(false)">{{ 'By time' | t }}</button>
                    <button type="button" [attr.aria-pressed]="loudestFirst()" (click)="loudestFirst.set(true)">{{ 'Loudest first' | t }}</button>
                  </div>
                </div>
                <div class="npp__passes npp__passes--scroll">
                  <table class="npp__table">
                    <tr><th>{{ 'Time' | t }}</th><th>{{ 'Flight' | t }}</th><th class="npp__loud" [title]="'Loudest second' | t">LAmax</th>
                        <th [title]="'Sound exposure level: the whole pass, as if it lasted one second' | t">SEL</th><th [title]="'Distance to the aircraft at that moment' | t">km</th></tr>
                    @for (p of passes(); track p.startUtc + p.icao24) {
                      <tr (click)="showPass(p)"><td><button type="button" class="npp__pass" [title]="'Show in the graph' | t">{{ clockOf(p.loudestUtc) }}</button></td>
                          <td>{{ p.callsign || p.icao24.toUpperCase() }}</td>
                          <td class="npp__loud"><i [style.width.%]="(p.lmax_dB - 40) * 2"></i><span>{{ level(p.lmax_dB) }}</span></td>
                          <td>{{ level(p.sel_dB) }}</td><td>{{ p.distance_m / 1000 | number:'1.1-1' }}</td></tr>
                    }
                  </table>
                </div>
              }
              <p class="npp__note">{{ 'Virtual station: aircraft noise computed, not measured. This Lden is for this period; the official one is for a year.' | t }}</p>
            }
          } @else {
            <div class="npp__empty">
              <span class="npp__empty-icon">📈</span>
              <span>{{ 'Nothing recorded in the last 24 hours' | t }}</span>
            </div>
          }
        </div>
      }

      <!-- ══ TAB 4: yearly indicators and latest aircraft ═════════════════ -->
      @if (activeTab() === 'year' && past) {
        <div class="npp__body"><app-noise-period [pointId]="point.id" [isPublic]="point.isPublic !== false" [passLevel]="passLevel"/></div>
      } @else if (activeTab() === 'year') {
        <div class="npp__body">
          @if (indicators(); as y) {
            <div class="npp__lden">
              <span class="npp__lden-val">{{ y.lden_dB === null ? '–' : (y.lden_dB | number:'1.1-1') }}</span>
              <span>
                <strong>Lden, dB(A)</strong>{{ y.partial ? ' · ' + ('partial' | t) : '' }}<br>
                {{ '{0} recorded out of 365 days' | t:recorded(y.daysRecorded) }}
              </span>
            </div>
            @if (y.lden_dB === null) {
              <p class="npp__note">{{ 'It needs some day, evening and night, and at least one aircraft heard.' | t }}</p>
            } @else if (y.zone !== null) {
              <p class="npp__note">{{ '{0} of the Walloon noise exposure plan. For information only: the official zones come from a ten-year forecast.' | t:(y.zone ? "In the range of zone " + y.zone : "Below the zones") }}</p>
            }
            <table class="npp__table">
              <tr><th>{{ 'Mean level' | t }}</th><th>dB(A)</th><th>{{ 'Recorded' | t }}</th></tr>
              <tr><td>{{ 'Day, 7–19 h' | t }}</td>      <td>{{ level(y.day.leq_dB) }}</td>    <td>{{ y.day.hoursRecorded | number:'1.0-0' }} h</td></tr>
              <tr><td>{{ 'Evening, 19–23 h' | t }}</td> <td>{{ level(y.evening.leq_dB) }}</td><td>{{ y.evening.hoursRecorded | number:'1.0-0' }} h</td></tr>
              <tr><td>{{ 'Night, 23–7 h' | t }}</td>    <td>{{ level(y.night.leq_dB) }}</td>  <td>{{ y.night.hoursRecorded | number:'1.0-0' }} h</td></tr>
            </table>
            @if (!y.durable) {
              <p class="npp__note">⚠ {{ 'Kept in memory only: a restart of the server erases it.' | t }}</p>
            }

            <h4 class="npp__passes-title">{{ '{0} aircraft above {1} dB(A) in 24 h' | t:y.passCount:passLevel }}</h4>
            @if (y.passes.length > 0) {
              <div class="npp__passes">
                <table class="npp__table">
                  <tr><th>UTC</th><th>{{ 'Flight' | t }}</th><th [title]="'Loudest second' | t">LAmax</th>
                      <th [title]="'Sound exposure level: the whole pass, as if it lasted one second' | t">SEL</th><th>km</th></tr>
                  @for (p of y.passes; track p.startUtc + p.icao24) {
                    <tr><td>{{ p.loudestUtc | date:'HH:mm' : 'UTC' }}</td><td>{{ p.callsign || p.icao24.toUpperCase() }}</td>
                        <td>{{ level(p.lmax_dB) }}</td><td>{{ level(p.sel_dB) }}</td><td>{{ p.distance_m / 1000 | number:'1.1-1' }}</td></tr>
                  }
                </table>
              </div>
            }
          } @else if (indicatorsFailed()) {
            <div class="npp__empty">
              <span>{{ 'The indicators could not be loaded.' | t }}</span>
              <button class="npp__retry" (click)="onYearTab()">{{ 'Retry' | t }}</button>
            </div>
          } @else {
            <div class="npp__skeleton"><div class="npp__skeleton-shine"></div></div>
          }
        </div>
      }

      @if (activeTab() === 'night') {
        <div class="npp__body"><app-noise-night [pointId]="point.id" [timezone]="timezone" [passLevel]="passLevel" [inReplay]="past !== null"/></div>
      }

      @if (activeTab() === 'report') {
        <div class="npp__body"><app-noise-report [station]="station"/></div>
      }

      } <!-- /live -->

      } <!-- /full view -->

    </div>
  `,
  styles: [`
    /* ── Root ───────────────────────────────────────────────────────────── */
    /*  :host fills whatever width the Leaflet popup content div gives us   */
    /*  (controlled by .noise-point-leaflet-popup in styles.scss → 320px). */
    :host {
      display: block;
      width: 100%;
      overflow: hidden;
      box-sizing: border-box;
    }
    /* compact host needs to shrink with content */
    :host:has(.npp--compact) {
      width: fit-content;
      overflow: visible;
    }

    /* ── Colours, also those of the graph, the dial and the report inside ───── */
    .npp {
      color-scheme: light;
      --np-bg: #ffffff; --np-sunk: #f1f5f9; --np-card: #f8fafc; --np-line: #e2e8f0;
      --np-track: #e8edf5; --np-edge: #cbd5e1; --np-btn: #f8fafc; --np-on: #dbeafe;
      --np-strong: #0f172a; --np-ink: #1f2937; --np-mid: #475569; --np-soft: #64748b;
      --np-base: #94a3b8; --np-link: #1d4ed8; --np-data: #2a78d6; --np-low: #86b6ef;
      --np-high: #104281; --np-moment: #c2410c; --np-warn: #9a3412; --np-day: #f1f6fd;
      --np-evening: #e0e9f7; --np-night: #c9d6ec; --np-tip: rgba(255, 255, 255, .96); --np-shine: rgba(255, 255, 255, .6);
      --np-quiet: #15803d; --np-moderate: #a16207; --np-loud: #c2410c; --np-intense: #dc2626;
      --np-header: linear-gradient(135deg, #1e3a8a 0%, #1d4ed8 100%); --np-btn-ink: #1e3a8a;
    }
    .npp--dark {
      color-scheme: dark;
      --np-bg: #0f1b30; --np-sunk: #0b1526; --np-card: #16233d; --np-line: #22324d;
      --np-track: #1d2c47; --np-edge: #33466a; --np-btn: #1a2a47; --np-on: #24395f;
      --np-strong: #f8fafc; --np-ink: #e2e8f0; --np-mid: #b6c2d4; --np-soft: #94a3b8;
      --np-base: #64748b; --np-link: #7dd3fc; --np-data: #3e9bf0; --np-low: #1f5fae;
      --np-high: #d8f1ff; --np-moment: #fb923c; --np-warn: #fdba74; --np-day: #16274a;
      --np-evening: #132140; --np-night: #0a1222; --np-tip: rgba(8, 15, 30, .95); --np-shine: rgba(255,255,255,.08);
      --np-quiet: #4ade80; --np-moderate: #fbbf24; --np-loud: #fb923c; --np-intense: #f87171;
      --np-header: linear-gradient(135deg, #0f172a 0%, #1e3a5f 100%); --np-btn-ink: #dbeafe;
    }

    .npp {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      width: 100%;
      --npp-screen: calc(100vw - 48px);   /* never wider than the screen */
      min-width: min(340px, var(--npp-screen));
      max-width: var(--npp-screen);
      box-sizing: border-box;
      color: var(--np-ink);
      background: var(--np-bg);
      border-radius: 0;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }

    /* ── Compact (lite) mode ─────────────────────────────────────────────── */
    .npp--compact {
      width: auto !important;
      min-width: 160px;
      max-width: 260px;
      background: rgba(10, 18, 36, 0.88);
      backdrop-filter: blur(8px);
      border-radius: 8px !important;
      overflow: visible !important;
    }
    .npp__compact {
      display:     flex;
      align-items: center;
      gap:         0.4rem;
      padding:     0.3rem 0.45rem 0.3rem 0.55rem;
    }
    .npp__compact-icon { font-size: 0.8rem; flex-shrink: 0; }
    .npp__compact-info {
      display:     flex;
      align-items: baseline;
      gap:         0.3rem;
      flex-wrap:   wrap;
      min-width:   0;
    }
    .npp__compact-name {
      font-size:   0.72rem;
      font-weight: 700;
      color:       #e2e8f0;
      white-space: nowrap;
      overflow:    hidden;
      text-overflow: ellipsis;
      max-width:   110px;
    }
    .npp__compact-db {
      font-family:    'Cascadia Code', 'Fira Code', monospace;
      font-size:      0.72rem;
      font-weight:    800;
      white-space:    nowrap;
      &--quiet    { color: #4ade80; }
      &--moderate { color: #fbbf24; }
      &--loud     { color: #fb923c; }
      &--intense  { color: #f87171; }
    }
    .npp__compact-expand {
      background:    rgba(255,255,255,0.12);
      border:        1px solid rgba(255,255,255,0.2);
      border-radius: 5px;
      color:         #7dd3fc;
      font-size:     0.8rem;
      line-height:   1;
      padding:       0.15rem 0.3rem;
      cursor:        pointer;
      flex-shrink:   0;
      transition:    background 0.15s, color 0.15s;
      &:hover { background: rgba(255,255,255,0.22); color: #fff; }
    }
    .npp__compact-close {
      background:    rgba(255,255,255,0.10);
      border:        1px solid rgba(255,255,255,0.18);
      border-radius: 5px;
      color:         rgba(255,255,255,0.55);
      font-size:     0.7rem;
      line-height:   1;
      padding:       0.15rem 0.3rem;
      cursor:        pointer;
      flex-shrink:   0;
      transition:    background 0.15s, color 0.15s;
      &:hover { background: rgba(239,68,68,0.25); color: #fca5a5; border-color: rgba(239,68,68,0.4); }
    }

    /* ── Header ──────────────────────────────────────────────────────────── */
    /*  Right padding reduced — collapse btn is now inside npp__header-right */
    .npp__header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.65rem 0.75rem 0.6rem 0.85rem;
      background: var(--np-header);
      gap: 0.5rem;
      min-width: 0;
      box-sizing: border-box;
    }
    .npp__header-left {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      min-width: 0;
      flex: 1;
    }
    .npp__header app-help { color: #fff; }
    .npp__header-right {
      display:     flex;
      align-items: center;
      gap:         0.4rem;
      flex-shrink: 0;
    }
    .npp__collapse-btn {
      background:    rgba(255,255,255,0.12);
      border:        1px solid rgba(255,255,255,0.2);
      border-radius: 5px;
      color:         rgba(255,255,255,0.65);
      font-size:     0.8rem;
      line-height:   1;
      padding:       0.15rem 0.3rem;
      cursor:        pointer;
      flex-shrink:   0;
      transition:    background 0.15s, color 0.15s;
      &:hover { background: rgba(255,255,255,0.22); color: #fff; }
    }
    .npp__icon {
      font-size: 1.15rem;
      flex-shrink: 0;
      line-height: 1;
    }
    .npp__title-block {
      display: flex;
      flex-direction: column;
      gap: 0.18rem;
      min-width: 0;   /* allow text to truncate */
      flex: 1;
    }
    .npp__name {
      font-size: 0.82rem;
      font-weight: 700;
      color: #f8fafc;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      line-height: 1.2;
      /* no fixed max-width — it now stretches to available space */
    }
    .npp__id {
      font-size: 0.68rem;
      color: #94a3b8;
      line-height: 1;
      font-family: 'Cascadia Code', 'Fira Code', monospace;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .npp__cone { margin-top: 0.6rem; }

    .npp__radius-badge {
      font-size: 0.66rem;
      font-weight: 700;
      white-space: nowrap;
      background: rgba(255,255,255,0.13);
      color: #bae6fd;
      border-radius: 9999px;
      padding: 0.18rem 0.5rem;
      flex-shrink: 0;
      line-height: 1.4;
    }

    /* ── Tab bar ─────────────────────────────────────────────────────────── */
    .npp__tabs {
      display: flex;
      flex-wrap: wrap;   /* a name is never cut: the last tabs go below */
      border-bottom: 1px solid var(--np-line);
      background: var(--np-sunk);
    }
    .npp__tab {
      flex: 1 0 auto;
      padding: 0.5rem 0.25rem;
      font-size: 0.70rem;
      font-weight: 600;
      font-family: inherit;
      border: none;
      background: transparent;
      cursor: pointer;
      color: var(--np-soft);
      transition: color 0.15s, border-bottom-color 0.15s;
      border-bottom: 2px solid transparent;
      margin-bottom: -1px;
      line-height: 1.3;
      white-space: nowrap;
      text-align: center;
      &:hover { color: var(--np-link); }
      &.npp__tab--active {
        color: var(--np-link);
        border-bottom-color: var(--np-link);
        background: var(--np-bg);
      }
    }

    /* ── Body ────────────────────────────────────────────────────────────── */
    .npp__body {
      padding: 0.85rem 0.9rem 1rem;
      display: flex;
      flex-direction: column;
      gap: 0.7rem;
      max-height: calc(100dvh - 310px);   /* scrolls only when the window is too low for the content */
      overflow-y: auto;
      overflow-x: hidden;   /* never let content blow out horizontally */
      box-sizing: border-box;
      width: 100%;

      /* thin scrollbar so it doesn't eat into content */
      scrollbar-width: thin;
      scrollbar-color: var(--np-edge) transparent;
      &::-webkit-scrollbar { width: 4px; }
      &::-webkit-scrollbar-thumb { background: var(--np-edge); border-radius: 4px; }
    }
    .npp__divider {
      height: 1px; background: var(--np-track); margin: 0.1rem 0;
    }

    /* ── Live indicator ──────────────────────────────────────────────────── */
    .npp__live-row {
      display: flex; align-items: center; gap: 0.45rem;
      justify-content: center;
    }
    .npp__live-dot {
      width: 8px; height: 8px; border-radius: 50%;
      background: var(--np-soft); flex-shrink: 0;
      &--active {
        background: #22c55e;
        box-shadow: 0 0 0 3px rgba(34,197,94,.25);
        animation: npp-live-pulse 1.8s ease-in-out infinite;
      }
    }
    .npp__live-label {
      font-size: 0.7rem; color: var(--np-soft); font-weight: 500;
      letter-spacing: 0.04em;
    }
    @keyframes npp-live-pulse {
      0%, 100% { box-shadow: 0 0 0 2px rgba(34,197,94,.3); }
      50%       { box-shadow: 0 0 0 6px rgba(34,197,94,.1); }
    }

    /* ── Gauge ───────────────────────────────────────────────────────────── */
    .npp__gauge-wrap {
      display: flex; flex-direction: column; align-items: center;
      gap: 0.4rem; padding: 0.3rem 0 0.1rem;
    }
    .npp__gauge-value {
      font-size: 2.3rem; font-weight: 800; line-height: 1;
      font-family: 'Cascadia Code', 'Fira Code', monospace;
      &--quiet    { color: var(--np-quiet); }
      &--moderate { color: var(--np-moderate); }
      &--loud     { color: var(--np-loud); }
      &--intense  { color: var(--np-intense); }
    }
    .npp__gauge-unit {
      font-size: 0.95rem; font-weight: 500; opacity: 0.65; margin-left: 0.12rem;
    }
    .npp__gauge-bar-wrap {
      width: 100%; height: 8px;
      background: var(--np-track); border-radius: 9999px; overflow: hidden;
    }
    .npp__gauge-bar {
      height: 100%; border-radius: 9999px; transition: width 0.6s ease;
      &--quiet    { background: linear-gradient(90deg, #4ade80, #22c55e); }
      &--moderate { background: linear-gradient(90deg, #fbbf24, #f59e0b); }
      &--loud     { background: linear-gradient(90deg, var(--np-moment), #f97316); }
      &--intense  { background: linear-gradient(90deg, #f87171, #ef4444); }
    }
    .npp__gauge-label {
      font-size: 0.70rem; font-weight: 700;
      text-transform: uppercase; letter-spacing: 0.09em;
      &--quiet    { color: var(--np-quiet); }
      &--moderate { color: var(--np-moderate); }
      &--loud     { color: var(--np-loud); }
      &--intense  { color: var(--np-intense); }
    }

    /* ── Meta grid ───────────────────────────────────────────────────────── */
    .npp__meta-grid {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 0.4rem 0.7rem;
      align-items: baseline;
      width: 100%;
    }
    .npp__meta-key {
      font-size: 0.70rem; color: var(--np-soft); font-weight: 500; white-space: nowrap;
    }
    .npp__meta-val {
      font-size: 0.73rem; color: var(--np-ink); font-weight: 600;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      &--mono {
        font-family: 'Cascadia Code', 'Fira Code', monospace;
        color: var(--np-link);
      }
    }
    .npp__meta-muted { color: var(--np-soft); font-weight: 400; }

    /* ── Contributions list ──────────────────────────────────────────────── */
    /*  Total usable width at 320px - 2×0.9rem padding ≈ 288px.             */
    /*  Columns: id block (5.5rem) | bar (1fr) | dB (3rem) | km (3rem)      */
    /*  + 3 gaps of 0.35rem ≈ 288 - 88 - 48 - 48 - 3 = ok                   */
    .npp__contrib-list {
      display: flex; flex-direction: column; gap: 0.45rem;
      width: 100%; overflow: hidden;
    }
    .npp__contrib-row {
      display: grid;
      grid-template-columns: 5.5rem 1fr 3rem 3rem;
      align-items: center;
      gap: 0.35rem;
      width: 100%;
      min-width: 0;
    }
    .npp__contrib-id {
      display: flex; flex-direction: column; gap: 0.1rem;
      min-width: 0; overflow: hidden;
    }
    .npp__contrib-icao {
      font-family: 'Cascadia Code', 'Fira Code', monospace;
      font-size: 0.70rem; font-weight: 700; color: var(--np-link); line-height: 1.2;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .npp__contrib-cs {
      font-size: 0.63rem; color: var(--np-soft); line-height: 1.2;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .npp__contrib-bar-wrap {
      height: 6px; background: var(--np-track); border-radius: 9999px;
      overflow: hidden; min-width: 0;
    }
    .npp__contrib-bar {
      height: 100%; border-radius: 9999px; transition: width 0.4s ease;
      &--quiet    { background: #22c55e; }
      &--moderate { background: #f59e0b; }
      &--loud     { background: #f97316; }
      &--intense  { background: #ef4444; }
    }
    .npp__contrib-val {
      font-family: 'Cascadia Code', 'Fira Code', monospace;
      font-size: 0.70rem; font-weight: 700; color: var(--np-strong);
      text-align: right; white-space: nowrap;
    }
    .npp__contrib-dist {
      font-size: 0.63rem; color: var(--np-soft);
      text-align: right; white-space: nowrap;
    }

    /* ── History tab ─────────────────────────────────────────────────────── */
    .npp--wide { width: min(620px, var(--npp-screen)); }
    .npp__hero { display: grid; grid-template-columns: 200px 1fr; align-items: center; gap: 1.1rem; }
    .npp__side { display: flex; flex-direction: column; gap: 0.7rem; min-width: 0; }
    .npp__shown { margin: 0; font-size: 0.7rem; color: var(--np-mid); }
    .npp__figures {
      display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.4rem;
      div { display: flex; flex-direction: column; gap: 0.1rem; padding: 0.45rem 0.2rem; text-align: center; background: var(--np-card); border: 1px solid var(--np-line); border-radius: 9px; }
      small { font-size: 0.66rem; font-weight: 600; color: var(--np-soft); }
      b { font-size: 1.2rem; line-height: 1.15; color: var(--np-strong); font-variant-numeric: tabular-nums; }
    }
    .npp__periods { display: grid; gap: 0.35rem; margin: 0; font-size: 0.72rem;
      div { display: grid; grid-template-columns: 6.6rem 1fr 2.4rem; align-items: center; gap: 0.5rem; }
      dt { font-weight: 600; color: var(--np-ink); small { font-weight: 400; color: var(--np-soft); } }
      dd { margin: 0; text-align: right; font-weight: 700; color: var(--np-strong); font-variant-numeric: tabular-nums; } }
    .npp__meter { height: 6px; background: var(--np-track); border-radius: 99px; overflow: hidden;
      i { display: block; height: 100%; background: linear-gradient(90deg, var(--np-low), var(--np-data)); border-radius: 99px; animation: npp-grow 0.8s cubic-bezier(.2, .8, .2, 1) both; } }
    @keyframes npp-grow { from { width: 0; } }
    .npp__passes-bar { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem;
      div { display: flex; padding: 2px; background: var(--np-sunk); border-radius: 7px; }
      button { min-height: 24px; padding: 0 0.6rem; font: 600 0.68rem/1 inherit; color: var(--np-soft); background: none; border: 0; border-radius: 5px; cursor: pointer;
        &[aria-pressed='true'] { color: var(--np-strong); background: var(--np-on); }
        &:focus-visible { outline: 2px solid var(--np-link); } } }
    .npp__passes--scroll { flex-shrink: 0; max-height: 122px; overflow-y: auto; scrollbar-width: thin; scrollbar-color: var(--np-edge) transparent;
      tr:has(td) { cursor: pointer; &:hover { background: var(--np-card); } }
      th { position: sticky; top: 0; z-index: 1; background: var(--np-bg); } }
    .npp__pass { padding: 0; border: 0; background: none; font: inherit; color: var(--np-link); cursor: pointer; &:hover { text-decoration: underline; } &:focus-visible { outline: 2px solid var(--np-link); } }
    .npp__table .npp__loud { width: 38%; text-align: left;
      i { display: inline-block; max-width: calc(100% - 3rem); height: 6px; margin-right: 0.4rem; vertical-align: middle; background: var(--np-data); border-radius: 0 3px 3px 0; }
      span { font-weight: 700; color: var(--np-strong); } }
    @media (prefers-reduced-motion: reduce) { .npp__meter i { animation: none; } }
    /* On a phone: above the bar of the replay. */
    @media (max-width: 600px) {
      .npp__header { flex-wrap: wrap; }          /* the name, then the buttons */
      .npp__header-left { flex-basis: 100%; }
      .npp__header-right { margin-left: auto; }
      .npp__tabs { display: grid; grid-template-columns: repeat(3, 1fr); }
      .npp__body { max-height: max(220px, calc(100dvh - 400px)); }
      .npp__hero { grid-template-columns: 1fr; } app-noise-dial { width: 190px; margin: 0 auto; }
    }

    /* ── Yearly indicators ───────────────────────────────────────────────── */
    .npp__lden { display: flex; align-items: center; gap: 0.7rem; font-size: 0.72rem; line-height: 1.5; color: var(--np-mid); }
    .npp__lden-val { font-size: 1.9rem; font-weight: 800; color: var(--np-strong); }
    .npp__note { margin: 0; font-size: 0.68rem; line-height: 1.4; color: var(--np-soft); }
    .npp__table {
      width: 100%; border-collapse: collapse; font-size: 0.72rem;
      th { font-weight: 600; color: var(--np-soft); }
      th, td { padding: 0.18rem 0.3rem 0.18rem 0; text-align: right; border-bottom: 1px solid var(--np-track); }
      th:first-child, td:first-child { text-align: left; }
    }
    .npp__passes-title { margin: 0; font-size: 0.72rem; font-weight: 700; color: var(--np-strong); }
    .npp__passes { th:nth-child(2), td:nth-child(2) { text-align: left; } }
    .npp__retry { padding: 0.25rem 0.7rem; border: 1px solid var(--np-edge); border-radius: 6px; background: var(--np-bg); cursor: pointer; }

    /* ── Empty / skeleton ────────────────────────────────────────────────── */
    .npp__empty {
      display: flex; flex-direction: column; align-items: center;
      justify-content: center; gap: 0.4rem;
      padding: 1.2rem 0.5rem; color: var(--np-soft);
      font-size: 0.73rem; text-align: center;
    }
    .npp__empty-icon { font-size: 1.65rem; opacity: 0.55; }
    .npp__empty-sub  { font-size: 0.66rem; }

    .npp__skeleton {
      height: 90px; background: var(--np-track); border-radius: 6px;
      position: relative; overflow: hidden;
    }
    .npp__skeleton-shine {
      position: absolute; inset: 0;
      background: linear-gradient(90deg, transparent 0%, var(--np-shine) 50%, transparent 100%);
      animation: npp-shine 1.4s infinite;
    }
    @keyframes npp-shine { from { transform: translateX(-100%); } to { transform: translateX(100%); } }
  `],
})
export class NoisePointPopupComponent implements OnInit, OnDestroy {
  @Input({ required: true }) point!: PointProperties;
  /** False when the map shows whole past flights: no level of now, then. Set before the first display. */
  @Input() live = true;
  /** Period of the replay (Unix seconds): the history is that of this period. Set before the first display. */
  @Input() past: { from: number; to: number } | null = null;
  /** From which level this station counts a pass: its own setting, 45 dB(A) for most. */
  get passLevel(): number { return (this.point.settings ?? DEFAULT_SETTINGS).passLevelDb; }

  /** Latitude and longitude, for the report. */
  @Input() position: [number, number] = [0, 0];

  /** Of the airport, for the times of the history. */
  @Input() timezone = 'UTC';

  /** The map can keep this window on the screen. */
  @Input() pinnable = false;
  readonly pinned   = signal(false);
  @Output() pinRequested = new EventEmitter<void>();

  /** Emitted when the user clicks the close button in compact mode. */
  @Output() closeRequested = new EventEmitter<void>();

  private readonly noiseTick = inject(NoiseTickService);
  private readonly api       = inject(ApiService);
  private readonly cdr       = inject(ChangeDetectorRef);
  readonly theme             = inject(ThemeService);

  readonly activeTab      = signal<'noise' | 'contrib' | 'history' | 'night' | 'year' | 'report'>('noise');
  readonly compact        = signal(false);  // toggle between full and lite popup
  readonly loading        = signal(true);
  readonly historyLoading = signal(false);
  readonly historyFailed  = signal(false);
  /** Levels of the period, and the part shown by the graph. */
  readonly series         = signal<NoiseSeries | null>(null);
  readonly view           = signal<Window>({ from: 0, to: 1 });
  /** Lden and aircraft of a past period; those of Live are in their own tab. */
  readonly dayLevels      = signal<NoiseIndicators | null>(null);
  readonly shownNoise     = computed(() => summary(this.series()!, this.view()));
  readonly wholeNoise     = computed(() => summary(this.series()!, { from: this.series()!.from, to: endOf(this.series()!) }));
  readonly loudestFirst   = signal(false);
  readonly passes         = computed(() => {
    const all = this.dayLevels()?.passes ?? [];
    return this.loudestFirst() ? [...all].sort((a, b) => b.lmax_dB - a.lmax_dB) : all;
  });
  readonly shownPeriod    = computed(() => {
    const s = this.series()!, w = this.view();
    return w.from <= s.from && w.to >= endOf(s) ? tr('Whole period. Click the dial or zoom in the graph for a part of it.')
      : tr('Part shown: {0} → {1}, airport time', this.clock(w.from), this.clock(w.to));
  });
  /** Time of the replay, in the graph. */
  readonly moment         = computed(() => {
    const shown = this.liveItem()?.capturedAtUtc;
    return this.past && shown ? Date.parse(shown) / 1000 : null;
  });

  /**
   * The latest PointNoiseLiveItem from the 1-second NoiseTickService.
   * This is the SINGLE SOURCE OF TRUTH for the gauge, aircraft count, aircraft
   * list, and timestamp — ensuring all three tabs always agree with the marker.
   */
  readonly liveItem = signal<PointNoiseLiveItem | null>(null);

  /** Live Lp value updated every second from NoiseTickService (exact visible positions).
   *  Null when no aircraft is heard, like the marker. */
  readonly liveLp = signal<number | null>(null);

  readonly indicators       = signal<NoiseIndicators | null>(null);
  readonly indicatorsFailed = signal(false);

  private _histSub?:  Subscription;
  private _tickSub?:  Subscription;
  private _yearSub?:  Subscription;

  // ── Expose pure functions to template ─────────────────────────────────
  readonly category      = noiseCategory;
  readonly categoryLabel = categoryLabel;
  readonly barPct        = barPct;

  ngOnInit(): void {
    if (!this.live) return;
    // ── Seed immediately from the current snapshot ────────────────────────────
    // NoiseTickService holds a BehaviorSubject so data$ replays the latest value
    // on subscribe — liveItem is populated before the first tick arrives.
    // We still keep the subscription below to get live updates every second.
    const existing = this.noiseTick.snapshot.get(this.point.id);
    if (existing) {
      this.liveItem.set(existing);
      if (existing.hasData && existing.lpTotal_dB !== null && isFinite(existing.lpTotal_dB)) {
        this.liveLp.set(existing.lpTotal_dB);
      }
      this.loading.set(false);
    }

    // ── SINGLE SOURCE OF TRUTH: 1-second tick from NoiseTickService ──────────
    // Drives the gauge, aircraft count, timestamp AND the contributions list.
    // Identical source as the map marker icon → popup and marker always agree.
    this._tickSub = this.noiseTick.data$.subscribe(map => {
      const item = map.get(this.point.id);
      if (item) {
        this.liveItem.set(item);
        if (item.hasData && item.lpTotal_dB !== null && isFinite(item.lpTotal_dB)) {
          this.liveLp.set(item.lpTotal_dB);
        } else {
          this.liveLp.set(null);   // no aircraft in range: no old value
        }
        this.loading.set(false);
      }
      this.cdr.markForCheck();
    });
  }

  ngOnDestroy(): void {
    this._histSub?.unsubscribe();
    this._tickSub?.unsubscribe();
    this._yearSub?.unsubscribe();
  }

  onYearTab(): void {
    this.activeTab.set('year');
    if (this.past) return;   // the tab loads the past days itself
    this.indicatorsFailed.set(false);
    this._yearSub?.unsubscribe();
    this._yearSub = this.api.getPointIndicators(this.point.id).subscribe({
      next:  found => { this.indicators.set(found); this.cdr.markForCheck(); },
      error: ()    => { this.indicators.set(null); this.indicatorsFailed.set(true); this.cdr.markForCheck(); },
    });
  }

  get station(): ReportStation {
    return { id: this.point.id, name: this.point.name, lat: this.position[0], lon: this.position[1], halfAngleDeg: this.point.coneHalfAngleDeg, lengthKm: this.point.influenceRadiusKm, settings: this.point.settings };
  }

  level(dB: number | null): string { return dB === null ? '–' : tenth(dB); }

  recorded(days: number): string {
    return days < 2 ? `${Math.round(days * 24)} h` : tr('{0} days', Math.floor(days));
  }

  onContribTab(): void {
    this.activeTab.set('contrib');
    // No extra fetch needed: contributions come from noiseTick.data$ (same source as gauge)
  }

  onHistoryTab(): void {
    this.activeTab.set('history');
    // Always fetch fresh
    this._loadHistory();
  }

  private _loadHistory(): void {
    this.historyLoading.set(true);
    this.historyFailed.set(false);
    this._histSub?.unsubscribe();
    const past = this.past;
    // The server gives one day at most, the one of 25 hours included.
    const found: Observable<{ series: NoiseSeries | null; levels: NoiseIndicators | null }> = past
      ? this.api.getHistoryPointNoise(this.point.id, Math.max(past.from, past.to - 90_000), past.to)
          .pipe(map(noise => ({ series: pastSeries(noise), levels: noise.levels })))
      : this.api.getPointNoiseHistory(this.point.id, LIVE_STEP_S)
          .pipe(map(answer => ({ series: liveSeries(answer.observations ?? [], LIVE_STEP_S), levels: null })));
    this._histSub = found.subscribe({
      next: ({ series, levels }) => {
        if (series) this.view.set({ from: series.from, to: endOf(series) });
        this.series.set(series);
        this.dayLevels.set(levels);
        this.historyLoading.set(false);
      },
      error: () => {
        this.historyFailed.set(true);
        this.historyLoading.set(false);
      },
    });
  }

  clock(utc: number): string { return airportClock(utc, this.timezone); }
  clockOf(utc: string): string { return this.clock(Date.parse(utc) / 1000); }

  /** This aircraft in the graph, with a little time around it. */
  showPass(pass: NoisePass): void {
    const start = Date.parse(pass.startUtc) / 1000;
    this.show(start - 30, start + pass.durationSeconds + 30);
  }

  show(from: number, to: number): void { this.view.set(inside(this.series()!, from, to)); }

  periodsOf(d: NoiseIndicators): { name: string; hours: string; leq: number | null }[] {
    return [
      { name: tr('Day'), hours: '7–19 h', leq: d.day.leq_dB }, { name: tr('Evening'), hours: '19–23 h', leq: d.evening.leq_dB }, { name: tr('Night'), hours: '23–7 h', leq: d.night.leq_dB },
    ];
  }

  sortedContribs(list: AircraftNoiseContribution[]): AircraftNoiseContribution[] {
    return [...list].sort((a, b) => b.lp_dB - a.lp_dB);
  }
}

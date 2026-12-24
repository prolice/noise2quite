import {
  Component, Input, OnInit, OnDestroy, computed, signal, ChangeDetectionStrategy,
  inject, ChangeDetectorRef, Output, EventEmitter
} from '@angular/core';
import { CommonModule, DecimalPipe, DatePipe } from '@angular/common';
import { Observable, Subscription, map } from 'rxjs';
import { PointProperties, NoiseIndicators, NoisePass, AircraftNoiseContribution, PointNoiseLiveItem } from '../../../../core/models/geo-json.models';
import { ListeningConeComponent } from '../listening-cone/listening-cone';
import { NoiseChartComponent } from '../noise-chart/noise-chart.component';
import { airportClock } from '../../services/airport-time';
import { NoiseSeries, Window, endOf, inside, liveSeries, pastSeries, summary } from '../../services/noise-series';
import { NoiseTickService } from '../../services/noise-tick.service';
import { ApiService } from '../../../../core/services/api.service';

// ── Noise level thresholds — must match VirtualNoiseComputerService / buildNoiseIcon ──
// < 45 dB  → quiet    (green)
// 45–60 dB → moderate (amber)
// 60–75 dB → loud     (orange)
// > 75 dB  → intense  (red)
function noiseCategory(lp: number): 'quiet' | 'moderate' | 'loud' | 'intense' {
  if (lp < 45)  return 'quiet';
  if (lp < 60)  return 'moderate';
  if (lp < 75)  return 'loud';
  return 'intense';
}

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
  imports: [CommonModule, DecimalPipe, DatePipe, ListeningConeComponent, NoiseChartComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="npp" [class.npp--compact]="compact()" [class.npp--wide]="!compact() && live && activeTab() === 'history'">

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
          <button class="npp__compact-expand" (click)="compact.set(false)" title="Expand popup">⤢</button>
          <button class="npp__compact-close"  (click)="closeRequested.emit()" title="Close popup">✕</button>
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
            <span class="npp__id">{{ point.id }}</span>
          </div>
        </div>
        <div class="npp__header-right">
          <div class="npp__radius-badge" title="Listening cone: angle from the vertical, and length">
            {{ point.coneHalfAngleDeg }}° · {{ point.influenceRadiusKm.toFixed(1) }} km
          </div>
          <!-- Collapse to compact mode -->
          <button class="npp__collapse-btn" (click)="compact.set(true)" title="Collapse popup" aria-label="Collapse popup">⤡</button>
          <button class="npp__collapse-btn" (click)="closeRequested.emit()" title="Close popup" aria-label="Close popup">✕</button>
        </div>
      </div>

      @if (!live) {
        <div class="npp__body">
          <div class="npp__empty"><span>Noise levels are shown in Live and in Replay.</span></div>
          <app-listening-cone class="npp__cone" [halfAngleDeg]="point.coneHalfAngleDeg" [lengthKm]="point.influenceRadiusKm"/>
        </div>
      } @else {
      <!-- ── Tab bar ─────────────────────────────────────────────────────── -->
      <div class="npp__tabs">
        <button class="npp__tab" [class.npp__tab--active]="activeTab() === 'noise'"
                (click)="activeTab.set('noise')">🔊 Noise</button>
        <button class="npp__tab" [class.npp__tab--active]="activeTab() === 'contrib'"
                (click)="onContribTab()">✈ Aircraft</button>
        <button class="npp__tab" [class.npp__tab--active]="activeTab() === 'history'"
                (click)="onHistoryTab()">📈 History</button>
        @if (!past) {
          <button class="npp__tab" [class.npp__tab--active]="activeTab() === 'year'"
                  (click)="onYearTab()">📊 Lden</button>
        }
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
                <span class="npp__live-label">{{ past ? 'Replay' : 'Live · 1s' }}</span>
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
                <span class="npp__meta-key">Aircraft heard</span>
                <span class="npp__meta-val">
                  <strong>{{ item.aircraftCount }}</strong>
                  @if (item.aircraftCount === 0) { <em class="npp__meta-muted"> (none)</em> }
                </span>

                <span class="npp__meta-key">Last computed</span>
                <span class="npp__meta-val npp__meta-val--mono">
                  {{ item.capturedAtUtc | date:'HH:mm:ss' : 'UTC' }} UTC
                </span>

                <span class="npp__meta-key">Listening cone</span>
                <span class="npp__meta-val">{{ point.coneHalfAngleDeg }}° from the vertical, {{ point.influenceRadiusKm.toFixed(1) }} km</span>
              </div>
            }

          } @else if (loading()) {
            <div class="npp__skeleton"><div class="npp__skeleton-shine"></div></div>

          } @else {
            <div class="npp__empty">
              <span class="npp__empty-icon">🔕</span>
              @if (liveItem()) {
                <span>No aircraft in the cone</span>
              } @else {
                <span>No measurement yet</span>
                <span class="npp__empty-sub">Waiting for traffic data…</span>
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
                <span>No aircraft in the cone</span>
                <span class="npp__empty-sub">Listening cone: {{ point.coneHalfAngleDeg }}° from the vertical, {{ point.influenceRadiusKm.toFixed(1) }} km</span>
                <span class="npp__empty-sub">{{ item.aircraftCount === 0 ? 'No airborne aircraft detected' : item.aircraftCount + ' aircraft evaluated — all below noise threshold' }}</span>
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
              <span>The noise could not be loaded.</span>
              <button class="npp__retry" (click)="onHistoryTab()">Retry</button>
            </div>
          } @else if (series(); as s) {
            <app-noise-chart [series]="s" [timezone]="timezone" [passes]="dayLevels()?.passes ?? []" [moment]="moment()" [(view)]="view"/>

            @let n = shownNoise();
            <div class="npp__figures">
              <span class="npp__figures-title">{{ shownPeriod() }}</span>
              <div title="Constant level with the same energy, silence included"><small>LAeq</small><b>{{ level(n.laeq) }}</b></div>
              <div title="Loudest second"><small>LAmax</small><b>{{ level(n.lamax) }}</b></div>
              <div title="Periods with aircraft heard; two aircraft at the same time count as one"><small>Events</small><b>{{ n.events }}</b></div>
              <div title="Events that reach 70 dB(A)"><small>N70</small><b>{{ n.n70 }}</b></div>
            </div>
            @if (dayLevels(); as d) {
              <div class="npp__figures">
                <span class="npp__figures-title">Whole period, levels by time of day</span>
                <div title="Day-evening-night level: the evening counts 5 dB more and the night 10 dB more"><small>Lden</small><b>{{ level(d.lden_dB) }}</b></div>
                <div title="Day, 7 to 19 h"><small>Lday</small><b>{{ level(d.day.leq_dB) }}</b></div>
                <div title="Evening, 19 to 23 h"><small>Levening</small><b>{{ level(d.evening.leq_dB) }}</b></div>
                <div title="Night, 23 to 7 h"><small>Lnight</small><b>{{ level(d.night.leq_dB) }}</b></div>
              </div>
              <p class="npp__note">Aircraft only, computed and not measured. This Lden is for this period; the official one is for a year.</p>
              @if (d.passes.length > 0) {
                <h4 class="npp__passes-title">{{ d.passes.length }} aircraft passes above 45 dB(A)</h4>
                <div class="npp__passes npp__passes--scroll">
                  <table class="npp__table">
                    <tr><th>Time</th><th>Flight</th><th title="Loudest second">LAmax</th>
                        <th title="Sound exposure level: the whole pass, as if it lasted one second">SEL</th><th>km</th></tr>
                    @for (p of d.passes; track p.startUtc + p.icao24) {
                      <tr><td><button type="button" class="npp__pass" title="Show in the graph" (click)="showPass(p)">{{ clockOf(p.loudestUtc) }}</button></td>
                          <td>{{ p.callsign || p.icao24.toUpperCase() }}</td>
                          <td>{{ level(p.lmax_dB) }}</td><td>{{ level(p.sel_dB) }}</td><td>{{ p.distance_m / 1000 | number:'1.1-1' }}</td></tr>
                    }
                  </table>
                </div>
              }
            }
          } @else {
            <div class="npp__empty">
              <span class="npp__empty-icon">📈</span>
              <span>Nothing recorded in the last 24 hours</span>
            </div>
          }
        </div>
      }

      <!-- ══ TAB 4: yearly indicators and latest aircraft ═════════════════ -->
      @if (activeTab() === 'year') {
        <div class="npp__body">
          @if (indicators(); as y) {
            <div class="npp__lden">
              <span class="npp__lden-val">{{ y.lden_dB === null ? '–' : (y.lden_dB | number:'1.1-1') }}</span>
              <span>
                <strong>Lden, dB(A)</strong>{{ y.partial ? ' · partial' : '' }}<br>
                {{ recorded(y.daysRecorded) }} recorded out of 365 days
              </span>
            </div>
            @if (y.lden_dB === null) {
              <p class="npp__note">It needs some day, evening and night, and at least one aircraft heard.</p>
            } @else if (y.zone !== null) {
              <p class="npp__note">{{ y.zone ? "In the range of zone " + y.zone : "Below the zones" }} of the Walloon noise
                exposure plan. For information only: the official zones come from a ten-year forecast.</p>
            }
            <table class="npp__table">
              <tr><th>Mean level</th><th>dB(A)</th><th>Recorded</th></tr>
              <tr><td>Day, 7–19 h</td>      <td>{{ level(y.day.leq_dB) }}</td>    <td>{{ y.day.hoursRecorded | number:'1.0-0' }} h</td></tr>
              <tr><td>Evening, 19–23 h</td> <td>{{ level(y.evening.leq_dB) }}</td><td>{{ y.evening.hoursRecorded | number:'1.0-0' }} h</td></tr>
              <tr><td>Night, 23–7 h</td>    <td>{{ level(y.night.leq_dB) }}</td>  <td>{{ y.night.hoursRecorded | number:'1.0-0' }} h</td></tr>
            </table>
            @if (!y.durable) {
              <p class="npp__note">⚠ Kept in memory only: a restart of the server erases it.</p>
            }

            <h4 class="npp__passes-title">{{ y.passCount }} aircraft above 45 dB(A) in 24 h</h4>
            @if (y.passes.length > 0) {
              <div class="npp__passes">
                <table class="npp__table">
                  <tr><th>UTC</th><th>Flight</th><th title="Loudest second">LAmax</th>
                      <th title="Sound exposure level: the whole pass, as if it lasted one second">SEL</th><th>km</th></tr>
                  @for (p of y.passes; track p.startUtc + p.icao24) {
                    <tr><td>{{ p.loudestUtc | date:'HH:mm' : 'UTC' }}</td><td>{{ p.callsign || p.icao24.toUpperCase() }}</td>
                        <td>{{ level(p.lmax_dB) }}</td><td>{{ level(p.sel_dB) }}</td><td>{{ p.distance_m / 1000 | number:'1.1-1' }}</td></tr>
                  }
                </table>
              </div>
            }
          } @else if (indicatorsFailed()) {
            <div class="npp__empty">
              <span>The indicators could not be loaded.</span>
              <button class="npp__retry" (click)="onYearTab()">Retry</button>
            </div>
          } @else {
            <div class="npp__skeleton"><div class="npp__skeleton-shine"></div></div>
          }
        </div>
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

    .npp {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      width: 100%;
      min-width: 340px;   /* ensures full popup is 340px+ even with auto Leaflet width */
      box-sizing: border-box;
      color: #1f2937;
      background: #fff;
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
      background: linear-gradient(135deg, #0f172a 0%, #1e3a5f 100%);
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
      border-bottom: 1px solid #e5e7eb;
      background: #f9fafb;
      overflow: hidden;   /* prevent tab bar itself from growing wider */
    }
    .npp__tab {
      flex: 1;
      padding: 0.5rem 0.25rem;
      font-size: 0.70rem;
      font-weight: 600;
      font-family: inherit;
      border: none;
      background: transparent;
      cursor: pointer;
      color: #6b7280;
      transition: color 0.15s, border-bottom-color 0.15s;
      border-bottom: 2px solid transparent;
      margin-bottom: -1px;
      line-height: 1.3;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      text-align: center;
      &:hover { color: #1d4ed8; }
      &.npp__tab--active {
        color: #1d4ed8;
        border-bottom-color: #1d4ed8;
        background: #fff;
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
      scrollbar-color: #cbd5e1 transparent;
      &::-webkit-scrollbar { width: 4px; }
      &::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 4px; }
    }
    .npp__divider {
      height: 1px; background: #f1f5f9; margin: 0.1rem 0;
    }

    /* ── Live indicator ──────────────────────────────────────────────────── */
    .npp__live-row {
      display: flex; align-items: center; gap: 0.45rem;
      justify-content: center;
    }
    .npp__live-dot {
      width: 8px; height: 8px; border-radius: 50%;
      background: #94a3b8; flex-shrink: 0;
      &--active {
        background: #22c55e;
        box-shadow: 0 0 0 3px rgba(34,197,94,.25);
        animation: npp-live-pulse 1.8s ease-in-out infinite;
      }
    }
    .npp__live-label {
      font-size: 0.7rem; color: #94a3b8; font-weight: 500;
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
      &--quiet    { color: #16a34a; }
      &--moderate { color: #ca8a04; }
      &--loud     { color: #ea580c; }
      &--intense  { color: #dc2626; }
    }
    .npp__gauge-unit {
      font-size: 0.95rem; font-weight: 500; opacity: 0.65; margin-left: 0.12rem;
    }
    .npp__gauge-bar-wrap {
      width: 100%; height: 8px;
      background: #f1f5f9; border-radius: 9999px; overflow: hidden;
    }
    .npp__gauge-bar {
      height: 100%; border-radius: 9999px; transition: width 0.6s ease;
      &--quiet    { background: linear-gradient(90deg, #4ade80, #22c55e); }
      &--moderate { background: linear-gradient(90deg, #fbbf24, #f59e0b); }
      &--loud     { background: linear-gradient(90deg, #fb923c, #f97316); }
      &--intense  { background: linear-gradient(90deg, #f87171, #ef4444); }
    }
    .npp__gauge-label {
      font-size: 0.70rem; font-weight: 700;
      text-transform: uppercase; letter-spacing: 0.09em;
      &--quiet    { color: #16a34a; }
      &--moderate { color: #ca8a04; }
      &--loud     { color: #ea580c; }
      &--intense  { color: #dc2626; }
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
      font-size: 0.70rem; color: #6b7280; font-weight: 500; white-space: nowrap;
    }
    .npp__meta-val {
      font-size: 0.73rem; color: #1e293b; font-weight: 600;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      &--mono {
        font-family: 'Cascadia Code', 'Fira Code', monospace;
        color: #1d4ed8;
      }
    }
    .npp__meta-muted { color: #94a3b8; font-weight: 400; }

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
      font-size: 0.70rem; font-weight: 700; color: #1d4ed8; line-height: 1.2;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .npp__contrib-cs {
      font-size: 0.63rem; color: #6b7280; line-height: 1.2;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .npp__contrib-bar-wrap {
      height: 6px; background: #f1f5f9; border-radius: 9999px;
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
      font-size: 0.70rem; font-weight: 700; color: #111827;
      text-align: right; white-space: nowrap;
    }
    .npp__contrib-dist {
      font-size: 0.63rem; color: #94a3b8;
      text-align: right; white-space: nowrap;
    }

    /* ── History tab ─────────────────────────────────────────────────────── */
    .npp--wide { width: min(600px, calc(100vw - 48px)); }
    /* On a phone: above the bar of the replay. */
    @media (max-width: 600px) { .npp--wide .npp__body { max-height: max(220px, calc(100dvh - 400px)); overflow-y: auto; } }
    .npp__figures {
      display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.15rem 0.3rem;
      padding: 0.4rem 0.6rem; border: 1px solid #e5e7eb; border-radius: 8px;
      div { display: flex; flex-direction: column; align-items: center; }
      small { font-size: 0.66rem; font-weight: 600; color: #64748b; }
      b { font-size: 0.95rem; color: #111827; font-variant-numeric: tabular-nums; }
    }
    .npp__figures-title { grid-column: 1 / -1; font-size: 0.68rem; color: #4b5563; }
    .npp__passes--scroll { max-height: 130px; overflow-y: auto; }
    .npp__pass { padding: 0; border: 0; background: none; font: inherit; color: #1d4ed8; text-decoration: underline; cursor: pointer; }

    /* ── Yearly indicators ───────────────────────────────────────────────── */
    .npp__lden { display: flex; align-items: center; gap: 0.7rem; font-size: 0.72rem; line-height: 1.5; color: #4b5563; }
    .npp__lden-val { font-size: 1.9rem; font-weight: 800; color: #111827; }
    .npp__note { margin: 0; font-size: 0.68rem; line-height: 1.4; color: #6b7280; }
    .npp__table {
      width: 100%; border-collapse: collapse; font-size: 0.72rem;
      th { font-weight: 600; color: #6b7280; }
      th, td { padding: 0.18rem 0.3rem 0.18rem 0; text-align: right; border-bottom: 1px solid #f1f5f9; }
      th:first-child, td:first-child { text-align: left; }
    }
    .npp__passes-title { margin: 0; font-size: 0.72rem; font-weight: 700; color: #111827; }
    .npp__passes { th:nth-child(2), td:nth-child(2) { text-align: left; } }
    .npp__retry { padding: 0.25rem 0.7rem; border: 1px solid #cbd5e1; border-radius: 6px; background: #fff; cursor: pointer; }

    /* ── Empty / skeleton ────────────────────────────────────────────────── */
    .npp__empty {
      display: flex; flex-direction: column; align-items: center;
      justify-content: center; gap: 0.4rem;
      padding: 1.2rem 0.5rem; color: #94a3b8;
      font-size: 0.73rem; text-align: center;
    }
    .npp__empty-icon { font-size: 1.65rem; opacity: 0.55; }
    .npp__empty-sub  { font-size: 0.66rem; }

    .npp__skeleton {
      height: 90px; background: #e2e8f0; border-radius: 6px;
      position: relative; overflow: hidden;
    }
    .npp__skeleton-shine {
      position: absolute; inset: 0;
      background: linear-gradient(90deg, transparent 0%, rgba(255,255,255,.55) 50%, transparent 100%);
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

  /** Of the airport, for the times of the history. */
  @Input() timezone = 'UTC';

  /** Emitted when the user clicks the close button in compact mode. */
  @Output() closeRequested = new EventEmitter<void>();

  private readonly noiseTick = inject(NoiseTickService);
  private readonly api       = inject(ApiService);
  private readonly cdr       = inject(ChangeDetectorRef);

  readonly activeTab      = signal<'noise' | 'contrib' | 'history' | 'year'>('noise');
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
  readonly shownPeriod    = computed(() => {
    const s = this.series()!, w = this.view();
    return w.from <= s.from && w.to >= endOf(s) ? 'Whole period: zoom in for the figures of a part'
      : `Part shown: ${this.clock(w.from)} → ${this.clock(w.to)}, airport time`;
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
    this.indicatorsFailed.set(false);
    this._yearSub?.unsubscribe();
    this._yearSub = this.api.getPointIndicators(this.point.id).subscribe({
      next:  found => { this.indicators.set(found); this.cdr.markForCheck(); },
      error: ()    => { this.indicators.set(null); this.indicatorsFailed.set(true); this.cdr.markForCheck(); },
    });
  }

  level(dB: number | null): string { return dB === null ? '–' : dB.toFixed(1); }

  recorded(days: number): string {
    return days < 2 ? `${Math.round(days * 24)} h` : `${Math.floor(days)} days`;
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
    this.view.set(inside(this.series()!, start - 30, start + pass.durationSeconds + 30));
  }

  sortedContribs(list: AircraftNoiseContribution[]): AircraftNoiseContribution[] {
    return [...list].sort((a, b) => b.lp_dB - a.lp_dB);
  }
}

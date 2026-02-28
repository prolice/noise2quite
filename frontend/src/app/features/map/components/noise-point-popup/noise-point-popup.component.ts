import {
  Component, Input, OnInit, OnDestroy, signal, ChangeDetectionStrategy,
  inject, ChangeDetectorRef, Output, EventEmitter
} from '@angular/core';
import { CommonModule, DecimalPipe, DatePipe } from '@angular/common';
import { Subscription } from 'rxjs';
import { PointProperties, NoiseObservation, AircraftNoiseContribution, PointNoiseLiveItem } from '../../../../core/models/geo-json.models';
import { NoisePointPollingService } from '../../services/noise-point-polling.service';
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
  imports: [CommonModule, DecimalPipe, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="npp" [class.npp--compact]="compact()">

      <!-- ══ COMPACT (lite) VIEW ══════════════════════════════════════════ -->
      @if (compact()) {
        <div class="npp__compact">
          <span class="npp__compact-icon">📡</span>
          <div class="npp__compact-info">
            <span class="npp__compact-name">{{ point.name }}</span>
            @if (liveLp() !== null) {
              <span class="npp__compact-db" [class]="'npp__compact-db--' + category(liveLp()!)">
                {{ liveLp()! | number:'1.1-1' }}&thinsp;dB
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
          <div class="npp__radius-badge" [title]="'Influence radius: ' + point.influenceRadiusKm.toFixed(1) + ' km'">
            ⊙ {{ point.influenceRadiusKm.toFixed(1) }} km
          </div>
          <!-- Collapse to compact mode -->
          <button class="npp__collapse-btn" (click)="compact.set(true)" title="Collapse popup">⤡</button>
        </div>
      </div>

      <!-- ── Tab bar ─────────────────────────────────────────────────────── -->
      <div class="npp__tabs">
        <button class="npp__tab" [class.npp__tab--active]="activeTab() === 'noise'"
                (click)="activeTab.set('noise')">🔊 Noise</button>
        <button class="npp__tab" [class.npp__tab--active]="activeTab() === 'contrib'"
                (click)="onContribTab()">✈ Aircraft</button>
        <button class="npp__tab" [class.npp__tab--active]="activeTab() === 'history'"
                (click)="onHistoryTab()">📈 History</button>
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
                <span class="npp__live-dot" [class.npp__live-dot--active]="liveLp() !== null"></span>
                <span class="npp__live-label">{{ liveLp() !== null ? 'Live · 1s' : 'Last known' }}</span>
              </div>
              <div class="npp__gauge-value"
                   [class]="'npp__gauge-value--' + category(displayLp)">
                {{ displayLp | number:'1.1-1' }}
                <span class="npp__gauge-unit">dB</span>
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
                <span class="npp__meta-key">Aircraft in range</span>
                <span class="npp__meta-val">
                  <strong>{{ item.aircraftCount }}</strong>
                  @if (item.aircraftCount === 0) { <em class="npp__meta-muted"> (none)</em> }
                </span>

                <span class="npp__meta-key">Last computed</span>
                <span class="npp__meta-val npp__meta-val--mono">
                  {{ item.capturedAtUtc | date:'HH:mm:ss' : 'UTC' }} UTC
                </span>

                <span class="npp__meta-key">Influence radius</span>
                <span class="npp__meta-val">{{ point.influenceRadiusKm.toFixed(2) }} km</span>
              </div>
            }

          } @else if (loading()) {
            <div class="npp__skeleton"><div class="npp__skeleton-shine"></div></div>

          } @else {
            <div class="npp__empty">
              <span class="npp__empty-icon">🔕</span>
              <span>No measurement yet</span>
              <span class="npp__empty-sub">Waiting for traffic data…</span>
            </div>
          }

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
                <span>No aircraft in range</span>
                <span class="npp__empty-sub">Influence radius: {{ point.influenceRadiusKm.toFixed(1) }} km</span>
                <span class="npp__empty-sub">{{ item.aircraftCount === 0 ? 'No airborne aircraft detected' : item.aircraftCount + ' aircraft evaluated — all below noise threshold' }}</span>
              </div>
            }
          } @else {
            <!-- liveItem is null — first tick hasn't arrived yet -->
            <div class="npp__skeleton"><div class="npp__skeleton-shine"></div></div>
          }
        </div>
      }

      <!-- ══ TAB 3: 24h history sparkline ═════════════════════════════════ -->
      @if (activeTab() === 'history') {
        <div class="npp__body">
          @if (historyLoading()) {
            <div class="npp__skeleton"><div class="npp__skeleton-shine"></div></div>
          } @else if (history().length > 0) {
            <div class="npp__history-header">
              <span>Last {{ history().length }} observations</span>
              <span class="npp__history-range">
                {{ history()[0].capturedAtUtc | date:'HH:mm' : 'UTC' }} →
                {{ history()[history().length-1].capturedAtUtc | date:'HH:mm' : 'UTC' }} UTC
              </span>
            </div>
            <!-- Mini sparkline SVG -->
            <svg class="npp__sparkline" viewBox="0 0 220 50" preserveAspectRatio="none">
              <polyline
                [attr.points]="sparklinePoints(history())"
                fill="none" stroke="#2563eb" stroke-width="1.8"
                stroke-linejoin="round" stroke-linecap="round"/>
              <!-- Zero baseline -->
              <line x1="0" y1="48" x2="220" y2="48"
                    stroke="#e5e7eb" stroke-width="0.8"/>
            </svg>
            <div class="npp__history-stats">
              <div class="npp__history-stat">
                <span class="npp__history-stat-label">Min</span>
                <span class="npp__history-stat-val">{{ historyMin() | number:'1.1-1' }} dB</span>
              </div>
              <div class="npp__history-stat">
                <span class="npp__history-stat-label">Avg</span>
                <span class="npp__history-stat-val">{{ historyAvg() | number:'1.1-1' }} dB</span>
              </div>
              <div class="npp__history-stat">
                <span class="npp__history-stat-label">Max</span>
                <span class="npp__history-stat-val">{{ historyMax() | number:'1.1-1' }} dB</span>
              </div>
            </div>
          } @else {
            <div class="npp__empty">
              <span class="npp__empty-icon">📈</span>
              <span>No history yet (< 24h since startup)</span>
            </div>
          }
        </div>
      }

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
      min-width: 300px;   /* ensures full popup is 300px+ even with auto Leaflet width */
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
      max-height: 300px;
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
    .npp__history-header {
      display: flex; justify-content: space-between; align-items: center;
      font-size: 0.68rem; color: #6b7280; gap: 0.4rem;
      flex-wrap: wrap;
    }
    .npp__history-range {
      font-family: 'Cascadia Code', 'Fira Code', monospace;
      font-size: 0.65rem; white-space: nowrap;
    }
    .npp__sparkline {
      width: 100%; height: 52px; display: block;
      background: #f8fafc; border-radius: 6px;
      border: 1px solid #e5e7eb;
    }
    .npp__history-stats {
      display: flex; justify-content: space-around;
      border: 1px solid #e5e7eb; border-radius: 8px; padding: 0.5rem 0.35rem;
    }
    .npp__history-stat {
      display: flex; flex-direction: column; align-items: center; gap: 0.2rem;
    }
    .npp__history-stat-label {
      font-size: 0.62rem; color: #94a3b8; font-weight: 600;
      text-transform: uppercase; letter-spacing: 0.06em;
    }
    .npp__history-stat-val {
      font-size: 0.75rem; font-weight: 700; color: #111827;
      font-family: 'Cascadia Code', 'Fira Code', monospace;
    }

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

  /** Emitted when the user clicks the close button in compact mode. */
  @Output() closeRequested = new EventEmitter<void>();

  private readonly polling   = inject(NoisePointPollingService);
  private readonly noiseTick = inject(NoiseTickService);
  private readonly api       = inject(ApiService);
  private readonly cdr       = inject(ChangeDetectorRef);

  readonly activeTab      = signal<'noise' | 'contrib' | 'history'>('noise');
  readonly compact        = signal(false);  // toggle between full and lite popup
  readonly loading        = signal(true);
  readonly historyLoading = signal(false);
  readonly history        = signal<NoiseObservation[]>([]);

  /**
   * The latest PointNoiseLiveItem from the 1-second NoiseTickService.
   * This is the SINGLE SOURCE OF TRUTH for the gauge, aircraft count, aircraft
   * list, and timestamp — ensuring all three tabs always agree with the marker.
   */
  readonly liveItem = signal<PointNoiseLiveItem | null>(null);

  /** Live Lp value updated every second from NoiseTickService (exact visible positions).
   *  Retains the last known-good value across ticks so the popup always shows the
   *  same value as the marker (which uses lastKnownLp in MapComponent). */
  readonly liveLp = signal<number | null>(null);
  /** Last non-null Lp received from the tick stream — retained across computing/quiet ticks. */
  private _lastKnownLp: number | null = null;

  readonly historyMin = signal(0);
  readonly historyAvg = signal(0);
  readonly historyMax = signal(0);

  private _pollSub?:  Subscription;
  private _histSub?:  Subscription;
  private _tickSub?:  Subscription;

  // ── Expose pure functions to template ─────────────────────────────────
  readonly category      = noiseCategory;
  readonly categoryLabel = categoryLabel;
  readonly barPct        = barPct;

  ngOnInit(): void {
    // ── Seed immediately from the current snapshot ────────────────────────────
    // NoiseTickService holds a BehaviorSubject so data$ replays the latest value
    // on subscribe — liveItem is populated before the first tick arrives.
    // We still keep the subscription below to get live updates every second.
    const existing = this.noiseTick.snapshot.get(this.point.id);
    if (existing) {
      this.liveItem.set(existing);
      if (existing.hasData && existing.lpTotal_dB !== null && isFinite(existing.lpTotal_dB)) {
        this._lastKnownLp = existing.lpTotal_dB;
        this.liveLp.set(existing.lpTotal_dB);
      }
      this.loading.set(false);
    }

    // Subscribe to the shared 15s polling map only to resolve the initial loading state
    // when the tick snapshot has no entry yet (e.g. very first open).
    this._pollSub = this.polling.data$.subscribe(map => {
      if (this.loading()) {
        if (map.size > 0) this.loading.set(false);
      }
      this.cdr.markForCheck();
    });

    // ── SINGLE SOURCE OF TRUTH: 1-second tick from NoiseTickService ──────────
    // Drives the gauge, aircraft count, timestamp AND the contributions list.
    // Identical source as the map marker icon → popup and marker always agree.
    this._tickSub = this.noiseTick.data$.subscribe(map => {
      const item = map.get(this.point.id);
      if (item) {
        this.liveItem.set(item);
        if (item.hasData && item.lpTotal_dB !== null && isFinite(item.lpTotal_dB)) {
          this._lastKnownLp = item.lpTotal_dB;
          this.liveLp.set(item.lpTotal_dB);
        } else {
          // No new Lp this tick — keep showing last known-good value
          this.liveLp.set(this._lastKnownLp);
        }
        this.loading.set(false);
      } else {
        // Point not yet in the tick map — retain previous liveItem and liveLp
        this.liveLp.set(this._lastKnownLp);
      }
      this.cdr.markForCheck();
    });
  }

  ngOnDestroy(): void {
    this._pollSub?.unsubscribe();
    this._histSub?.unsubscribe();
    this._tickSub?.unsubscribe();
    this._lastKnownLp = null;
  }

  onContribTab(): void {
    this.activeTab.set('contrib');
    // No extra fetch needed: contributions come from noiseTick.data$ (same source as gauge)
  }

  onHistoryTab(): void {
    this.activeTab.set('history');
    // Always fetch fresh — history now includes 1Hz client-driven observations
    this._loadHistory();
  }

  private _loadHistory(): void {
    this.historyLoading.set(true);
    this._histSub?.unsubscribe();
    this._histSub = this.api.getPointNoiseHistory(this.point.id).subscribe({
      next: res => {
        const obs = res.observations ?? [];
        this.history.set(obs);
        if (obs.length) {
          const vals = obs.map(o => o.lpTotal_dB).filter(v => isFinite(v));
          this.historyMin.set(Math.min(...vals));
          this.historyMax.set(Math.max(...vals));
          this.historyAvg.set(vals.reduce((s, v) => s + v, 0) / vals.length);
        }
        this.historyLoading.set(false);
        this.cdr.markForCheck();
      },
      error: () => {
        this.historyLoading.set(false);
        this.cdr.markForCheck();
      }
    });
  }

  sortedContribs(list: AircraftNoiseContribution[]): AircraftNoiseContribution[] {
    return [...list].sort((a, b) => b.lp_dB - a.lp_dB);
  }

  /** Build SVG polyline points string for the sparkline. */
  sparklinePoints(obs: NoiseObservation[]): string {
    if (obs.length < 2) return '';
    const vals  = obs.map(o => o.lpTotal_dB).filter(v => isFinite(v));
    const min   = Math.min(...vals);
    const max   = Math.max(...vals);
    const range = max - min || 1;
    const w     = 220;
    const h     = 46; // leave 2px margin bottom

    return vals.map((v, i) => {
      const x = (i / (vals.length - 1)) * w;
      const y = h - ((v - min) / range) * h;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
  }
}


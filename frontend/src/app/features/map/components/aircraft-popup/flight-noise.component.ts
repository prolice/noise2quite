import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Subscription } from 'rxjs';
import { PointNoiseLiveItem } from '../../../../core/models/geo-json.models';
import { FlightNoise } from '../../../../core/models/history.models';
import { ApiService } from '../../../../core/services/api.service';
import { airportTime } from '../../services/airport-time';
import { NOISE_COLOURS, noiseCategory } from '../../services/noise-level';
import { NoiseTickService } from '../../services/noise-tick.service';
import { StationLocatorService, stationSign } from '../../services/station-locator';
import { TextPipe, tr } from '../../../../core/i18n/i18n';

export interface HeardRow { id: string; name: string; dB: number; at: number | null; state: 'done' | 'now' | 'next'; title: string }

/** A past flight. At `utc`, some stations are still to come; without it, the whole flight is shown. */
export function pastRows(heard: FlightNoise[], utc: number | null): HeardRow[] {
  return heard.map(h => ({
    id: h.pointId, name: h.pointName, dB: h.lmax_dB, at: h.loudestUtc,
    state: utc === null || utc >= h.endUtc ? 'done' : utc >= h.startUtc ? 'now' : 'next',
    title: tr('{0}: {1} dB(A) at its loudest, {2} m away. SEL {3} dB.', h.pointName, h.lmax_dB, Math.round(h.distance_m), h.sel_dB),
  }));
}

/** An aircraft of the live map: only what it does now is known. */
export function liveRows(noise: Map<string, PointNoiseLiveItem>, icao24: string): HeardRow[] {
  return [...noise.values()].flatMap(p => (p.contributions ?? []).filter(c => c.icao24 === icao24).map(c =>
    ({ id: p.pointId, name: '', dB: c.lp_dB, at: null, state: 'now' as const, title: tr('{0} m away', Math.round(c.distance_m)) })))
    .sort((a, b) => b.dB - a.dB);
}

/** With more rows than this, only the SHORT most useful ones are shown at first. */
const MANY = 4, SHORT = 3;

/** Those heard now, then the loudest already heard, in the order of the list. */
export function shortList(rows: HeardRow[]): HeardRow[] {
  if (rows.length <= MANY) return rows;
  const rank = { now: 0, done: 1, next: 2 };
  const kept = new Set([...rows].sort((a, b) => rank[a.state] - rank[b.state] || b.dB - a.dB).slice(0, SHORT));
  return rows.filter(r => kept.has(r));
}

/** Noise tab of the popup of an aircraft: the stations it made react. */
@Component({
  selector: 'app-flight-noise',
  standalone: true,
  imports: [DecimalPipe, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h3><button type="button" class="head" [attr.aria-expanded]="open()" (click)="toggled.emit()">
      {{ 'Stations' | t }} <b>{{ rows().length ? reached() + (reached() < rows().length ? ' / ' + rows().length : '') : '' }}</b>
      @if (loudest(); as l) { <span>{{ sign(l).id || sign(l).name }}</span><strong [style.background]="colour(l.dB)">{{ l.dB | number:'1.0-0' }}<small> dB</small></strong> }
    </button></h3>
    @if (!open()) {
    } @else if (failed()) {
      <p role="alert">{{ 'The list could not be loaded.' | t }} <button type="button" (click)="load()">{{ 'Try again' | t }}</button></p>
    } @else if (loading()) {
      <p role="status">{{ 'Computing the noise of this flight…' | t }}</p>
    } @else {
      <ul>
        @for (r of shown(); track r.id) {
          <li [class.next]="r.state === 'next'" [title]="r.title">
            <strong [style.background]="r.state === 'next' ? null : colour(r.dB)">{{ r.dB | number:'1.0-0' }}<small> dB</small></strong>
            @if (locator.known(r.id)) {
              <button type="button" class="find" [title]="'Show this station on the map' | t" (click)="locator.locate(r.id)"><b>{{ sign(r).id }}</b> {{ sign(r).name }}<i aria-hidden="true">🎯</i></button>
            } @else { <span><b>{{ sign(r).id }}</b> {{ sign(r).name }}</span> }
            <em>@if (r.state === 'now' && start() !== null) { <i>{{ 'now' | t }}</i> } {{ r.at === null ? '' : time(r.at) }}</em>
          </li>
        } @empty { <li class="none">{{ (start() === null ? 'No station hears this aircraft now.' : 'No station reached 45 dB(A) with this flight.') | t }}</li> }
      </ul>
      @if (short().length < rows().length) {
        <button type="button" class="all" (click)="all.set(!all())">{{ all() ? ('Show less' | t) : ('Show all {0} stations' | t:rows().length) }}</button>
      }
      @if (rows().length) {
        <p>{{ (start() === null ? 'Level now, this aircraft alone.' : 'Highest level of this flight alone, and when. Below 45 dB(A) is left out.') | t }}</p>
      }
    }
  `,
  styles: [`
    :host { display: block; }
    button { border: 0; background: none; color: #1d4ed8; font: inherit; text-decoration: underline; cursor: pointer; }
    h3 { margin: 0; }
    .head { display: flex; align-items: center; gap: 0.4rem; width: 100%; padding: 0.4rem 0; color: #334155; font-size: 0.74rem; font-weight: 700; text-align: left; text-decoration: none; }
    .head::before { content: '▸'; width: 0.6rem; color: #64748b; transition: transform 0.15s; }
    .head[aria-expanded='true']::before { transform: rotate(90deg); }
    .head b { flex: 1; color: #64748b; font-weight: 600; }
    .head span { overflow: hidden; max-width: 8rem; color: #64748b; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
    .head strong { width: 3.2rem; flex-shrink: 0; }
    .all { padding: 0.3rem 0; font-size: 0.7rem; font-weight: 600; text-decoration: none; }
    ul { max-height: 190px; scrollbar-width: thin; scrollbar-color: #cbd5e1 transparent; margin: 0; padding: 0; overflow-y: auto; list-style: none; }
    li { display: grid; grid-template-columns: 3.4rem minmax(0, 1fr) auto; align-items: center; gap: 0.5rem; padding: 0.22rem 0; border-bottom: 1px solid #f1f5f9; font-size: 0.72rem; color: #334155; }
    li:last-child { border-bottom: 0; }
    .find { position: relative; overflow: hidden; padding: 0.15rem 1.2rem 0.15rem 0; color: #1e3a8a; text-align: left; text-decoration: none; text-overflow: ellipsis; white-space: nowrap; }
    .find i { position: absolute; right: 0; top: 50%; margin: 0; padding: 0; background: none; color: #1d4ed8; font-size: 0.75rem; transform: translateY(-50%); }
    .find:hover { text-decoration: underline; }
    li > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    strong { padding: 0.12rem 0; border-radius: 6px; background: #e2e8f0; color: #fff; text-align: center; font-size: 0.74rem; }
    small { font-size: 0.58rem; font-weight: 600; }
    em { font-style: normal; font-variant-numeric: tabular-nums; color: #64748b; }
    i { margin-right: 0.2rem; padding: 0.05rem 0.3rem; border-radius: 9999px; background: #dbeafe; color: #1d4ed8; font-size: 0.6rem; font-style: normal; font-weight: 700; }
    .next, .next strong { color: #64748b; }
    .none { display: block; color: #64748b; }
    p { margin: 0.35rem 0 0; font-size: 0.64rem; color: #64748b; }
    button:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 1px; border-radius: 4px; }
    @media (prefers-reduced-motion: reduce) { .head::before { transition: none; } }
  `],
})
export class FlightNoiseComponent {
  private readonly api  = inject(ApiService);
  readonly locator = inject(StationLocatorService);
  private readonly tick = toSignal(inject(NoiseTickService).data$);

  @Input({ required: true }) set icao24(v: string) { this._icao24.set(v); }
  private readonly _icao24 = signal('');
  /** When the past flight started (Unix seconds). Null: the live map. */
  @Input({ alias: 'start' }) set startUtc(v: number | null) { this.start.set(v); }
  readonly start = signal<number | null>(null);
  /** The time of the replay. Null: the whole flight. */
  @Input() set utc(v: number | null) { this._utc.set(v); }
  private readonly _utc = signal<number | null>(null);
  @Input() timezone = 'UTC';
  /** Closed, one line gives the number of stations and the loudest. */
  @Input({ alias: 'open' }) set opened(v: boolean) { this.open.set(v); }
  readonly open = signal(true);
  @Output() toggled = new EventEmitter<void>();

  private readonly heard = signal<FlightNoise[]>([]);
  readonly loading = signal(false);
  readonly failed  = signal(false);
  readonly rows    = computed(() => this.start() === null ? liveRows(this.tick() ?? new Map(), this._icao24()) : pastRows(this.heard(), this._utc()));
  readonly short   = computed(() => shortList(this.rows()));
  readonly all     = signal(false);
  readonly shown   = computed(() => this.all() ? this.rows() : this.short());
  readonly loudest = computed(() => this.rows().filter(r => r.state !== 'next').reduce<HeardRow | null>((a, b) => a && a.dB >= b.dB ? a : b, null));
  readonly sign    = stationSign;
  readonly reached = computed(() => this.rows().filter(r => r.state !== 'next').length);

  constructor() {
    effect(stop => {
      const [icao24, start] = [this._icao24(), this.start()];
      if (!icao24 || start === null) return;
      untracked(() => this.load());
      stop(() => this.asked?.unsubscribe());
    });
  }

  private asked: Subscription | null = null;
  load(): void {
    this.asked?.unsubscribe();
    this.loading.set(true); this.failed.set(false); this.heard.set([]);
    this.asked = this.api.getHistoryFlightNoise(this._icao24(), this.start()!).subscribe({
      next:  heard => { this.heard.set(heard); this.loading.set(false); },
      error: () => { this.failed.set(true); this.loading.set(false); },
    });
  }

  time(utc: number): string { return airportTime(utc, this.timezone); }
  colour(dB: number): string { return NOISE_COLOURS[noiseCategory(dB)]; }
}

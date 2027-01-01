import { fromServer } from '../shared/server-texts';
import { DecimalPipe, formatNumber } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, LOCALE_ID, afterNextRender, computed, effect, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { catchError, forkJoin, of } from 'rxjs';
import { MeasureOverview } from '../../../core/models/measure.models';
import { Station } from '../../../core/models/station.models';
import { AdminService } from '../../../core/services/admin.service';
import { ApiService } from '../../../core/services/api.service';
import { ThemeService } from '../../../core/theme.service';
import { localStamp, stationAt } from '../measures/measure-figures';
import { PassRow, Series, View, axisOf, columns, fit, flightOf, fromHours, fromRuns, lasting, pan, passRow, signed, summary, timeStep, zoom } from './analysis-figures';
import { locale, TextPipe, tr } from '../../../core/i18n/i18n';
import { AdminBarComponent } from '../shared/admin-bar.component';

const STRIP = 46, PAD = { l: 46, r: 16, t: 30, b: 26 };
/** A change of view glides for this long, unless the visitor asked for less motion. */
const GLIDE_MS = 480;
/** Seconds shown before the entry and after the exit of a pass that is picked. */
const MARGIN = 90;
const SPANS = [{ name: tr('Day'), seconds: 0 }, { name: '6 h', seconds: 21600 }, { name: '1 h', seconds: 3600 }, { name: '10 min', seconds: 600 }, { name: '2 min', seconds: 120 }];

interface Period { date: string; station: number; start: number; length: number }

/**
 * The level of a real sound level meter and the level computed less than 100 m away, on one time axis: to zoom
 * in, and to look at each aircraft from the second it enters the listening zone of the station to the second
 * it leaves it.
 */
@Component({
  selector: 'app-admin-analysis',
  standalone: true,
  imports: [AdminBarComponent, DecimalPipe, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './analysis.component.html',
  styleUrls: ['../_admin-shared.scss', '../measures/measures.component.scss', './analysis.component.scss'],
  host: { '[attr.data-look]': 'theme.theme()' },
})
export class AdminAnalysisComponent {
  private readonly admin = inject(AdminService);
  private readonly api   = inject(ApiService);
  private readonly host  = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly theme = inject(ThemeService);
  readonly spans = SPANS;
  /** With the decimal sign of the other figures of the page. */
  private readonly comma = formatNumber(1.5, inject(LOCALE_ID), '1.1-1')[1];
  readonly signed = (value: number | null, digits = 1) => signed(value, digits).replace('.', this.comma);
  readonly lasting = lasting;

  readonly overview = signal<MeasureOverview | null>(null);
  readonly points   = signal<Station[]>([]);
  readonly error    = signal('');
  readonly loading  = signal(false);
  readonly date     = signal<string | null>(null);
  readonly station  = signal<number | null>(null);

  readonly period   = signal<Period | null>(null);
  readonly measured = signal<Series | null>(null);
  readonly virtual  = signal<Series | null>(null);
  /** Why there is no computed level, when there is none. */
  readonly noVirtual = signal('');
  readonly rows     = signal<PassRow[]>([]);
  readonly view     = signal<View>({ from: 0, to: 86400 });
  readonly picked   = signal<PassRow | null>(null);
  readonly hover    = signal<number | null>(null);
  readonly showMeasured = signal(true);
  readonly showVirtual  = signal(true);
  readonly onlyClear    = signal(false);
  private readonly width = signal(900);
  private readonly height = signal(360);
  readonly full = signal(false);
  /** Where the pointer is over the chart, in pixels, for the card that follows it. */
  readonly pointer = signal<{ x: number; left: boolean } | null>(null);

  private readonly chart = viewChild<ElementRef<HTMLCanvasElement>>('chart');
  private readonly strip = viewChild<ElementRef<HTMLCanvasElement>>('strip');
  private readonly scope = viewChild<ElementRef<HTMLElement>>('scope');
  private gliding = 0;
  private asked = 0;
  private drag: { x: number; view: View; moved: boolean } | null = null;

  readonly zone  = computed(() => this.overview()?.timezone ?? 'UTC');
  readonly days  = computed(() => [...(this.overview()?.store.days ?? [])].sort((a, b) => b.date.localeCompare(a.date)));
  readonly stations = computed(() => (this.overview()?.store.stations ?? []).map(id => ({ id, name: this.points().find(p => p.id === stationAt(id))?.name ?? null })));
  readonly stationName = computed(() => this.stations().find(s => s.id === this.station())?.name ?? '');
  readonly listening = computed(() => this.points().find(p => p.id === stationAt(this.station())) ?? null);
  readonly shown = computed(() => this.onlyClear() ? this.rows().filter(r => r.state === 'clear') : this.rows());
  readonly sum   = computed(() => summary(this.rows()));
  readonly axis  = computed(() => axisOf(...[this.measured(), this.virtual()].filter((s): s is Series => !!s)));
  readonly span  = computed(() => this.view().to - this.view().from);
  readonly spanText = computed(() => lasting(Math.round(this.span())));
  readonly whole = computed(() => this.span() >= (this.period()?.length ?? 0));
  private readonly clockFormat = computed(() => new Intl.DateTimeFormat(locale(), { timeZone: this.zone(), hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  private readonly shortFormat = computed(() => new Intl.DateTimeFormat(locale(), { timeZone: this.zone(), hour: '2-digit', minute: '2-digit' }));

  /** What is under the pointer. */
  readonly readout = computed(() => {
    const at = this.hover(), m = this.measured(), v = this.virtual();
    if (at == null || !this.period()) return null;
    const one = (s: Series | null) => s && s[at] === s[at] ? s[at] : null, measured = one(m), computedLevel = one(v);
    return { time: this.clock(at), measured, virtual: computedLevel, gap: measured != null && computedLevel != null ? computedLevel - measured : null };
  });

  constructor() {
    this.admin.getStations().subscribe({ next: p => this.points.set(p), error: () => {} });
    this.admin.getMeasures().subscribe({
      next: o => {
        this.overview.set(o);
        // Yesterday when it is there: its flights are known, those of today are not yet.
        const today = localStamp(o.now, o.timezone).slice(0, 10), days = this.days();
        this.date.set((days.find(d => d.date < today) ?? days[0])?.date ?? null);
        this.station.set(o.store.stations[0] ?? null);
        this.load();
      },
      error: e => this.error.set(fromServer(e?.error?.detail) ?? tr('The measures cannot be read.')),
    });

    afterNextRender(() => {
      const canvas = this.chart()!.nativeElement;
      const seen = new ResizeObserver(([e]) => { this.width.set(Math.max(320, Math.floor(e.contentRect.width))); this.height.set(Math.max(240, Math.floor(e.contentRect.height))); });
      seen.observe(canvas.parentElement!);
      // Not passive: the page must not scroll while the wheel zooms.
      const wheel = (e: WheelEvent) => { e.preventDefault(); this.zoomBy(e.deltaY > 0 ? 1.3 : 1 / 1.3, this.secondAt(e), false); };
      const screen = () => this.full.set(document.fullscreenElement === this.scope()?.nativeElement);
      document.addEventListener('fullscreenchange', screen);
      canvas.addEventListener('wheel', wheel, { passive: false });
      this.gone.onDestroy(() => { seen.disconnect(); canvas.removeEventListener('wheel', wheel); document.removeEventListener('fullscreenchange', screen); cancelAnimationFrame(this.gliding); });
    });
    effect(() => this.draw());
    effect(() => this.drawStrip());
  }
  private readonly gone = inject(DestroyRef);

  // ── Data ────────────────────────────────────────────────────────────────
  choose(date: string | null, station: number | null): void { this.date.set(date); this.station.set(station); this.load(); }

  load(): void {
    const date = this.date(), station = this.station(), o = this.overview();
    if (!date || station == null || !o) return;
    const mine = ++this.asked;
    this.loading.set(true); this.error.set(''); this.picked.set(null); this.hover.set(null);
    this.admin.getMeasureDay(date).subscribe({
      next: day => {
        if (mine !== this.asked) return;
        const start = day.start, length = day.end - day.start, hours: number[] = [];
        // Only the hours between the first and the last measure of the day: the others are not stored.
        for (let h = Math.floor(Math.max(start, day.from) / 3600); h * 3600 < Math.min(day.end, day.until); h++) hours.push(h);
        const until = Math.min(day.end, Math.floor(Date.now() / 1000) - 120), twin = this.points().some(p => p.id === stationAt(station)) || !this.points().length;
        this.noVirtual.set(!twin ? tr('No virtual station stands at this meter.') : until <= start ? tr('This day has not started.') : '');
        forkJoin({
          hours: !hours.length ? of([]) : forkJoin(hours.map(h => this.admin.getMeasureHour(station, h).pipe(catchError(() => of(null))))),
          noise: twin && until > start
            ? this.api.getHistoryPointNoise(stationAt(station), start, until).pipe(catchError(e => { this.noVirtual.set(fromServer(e?.error?.detail) ?? tr('The computed level cannot be read for this day.')); return of(null); }))
            : of(null),
        }).subscribe(({ hours: found, noise }) => {
          if (mine !== this.asked) return;
          const measured = fromHours(found.filter(h => !!h).map(h => ({ start: h!.start, levels: h!.levels })), start, length);
          this.period.set({ date, station, start, length });
          this.measured.set(measured);
          this.virtual.set(noise ? fromRuns(noise.runs, length) : null);
          this.rows.set((noise?.levels.passes ?? []).map(p => passRow(p, start, measured)).sort((a, b) => a.enter - b.enter));
          if (noise && !noise.runs.length && !this.noVirtual()) this.noVirtual.set(until < day.end ? tr('The flights of this day are not known yet: they are archived the next morning.') : tr('No aircraft was heard at this station that day.'));
          this.show({ from: 0, to: length }, false);
          this.loading.set(false);
          if (noise?.levels.passes.length) this.nameFlights(mine, start, until);
        });
      },
      error: e => { if (mine === this.asked) { this.loading.set(false); this.error.set(fromServer(e?.error?.detail) ?? tr('This day cannot be read.')); } },
    });
  }

  /** Type and movement of each aircraft, from the flights of the day. The list is long: it comes after the curves. */
  private nameFlights(mine: number, start: number, until: number): void {
    this.api.getHistoryTracks(start, until).subscribe({
      next: h => {
        if (mine !== this.asked) return;
        const picked = this.picked();
        const rows = this.rows().map(r => { const f = flightOf(h.tracks, r.icao24, start + r.loudest); return f ? { ...r, type: f.aircraftType, kind: f.kind } : r; });
        this.rows.set(rows);
        if (picked) this.picked.set(rows.find(r => r.icao24 === picked.icao24 && r.enter === picked.enter) ?? null);
      },
      error: () => {},
    });
  }

  // ── Time ────────────────────────────────────────────────────────────────
  clock(second: number): string { return this.clockFormat().format(((this.period()?.start ?? 0) + second) * 1000); }
  dayName(date: string): string { return new Intl.DateTimeFormat(locale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`)); }

  // ── View ────────────────────────────────────────────────────────────────
  private get length(): number { return this.period()?.length ?? 86400; }
  private plotWidth(): number { return this.width() - PAD.l - PAD.r; }
  private secondAt(e: { clientX: number }): number {
    const box = this.chart()!.nativeElement.getBoundingClientRect(), v = this.view();
    return v.from + Math.min(1, Math.max(0, (e.clientX - box.left - PAD.l) / this.plotWidth())) * (v.to - v.from);
  }
  /** Sets the view; glides to it when asked, so that the eye follows where it goes. */
  private show(to: View, glide = true): void {
    cancelAnimationFrame(this.gliding);
    const from = this.view();
    if (!glide || matchMedia('(prefers-reduced-motion: reduce)').matches) { this.view.set(to); return; }
    const t0 = performance.now();
    const frame = (now: number) => {
      const k = Math.min(1, (now - t0) / GLIDE_MS), e = k < .5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
      this.view.set({ from: from.from + (to.from - from.from) * e, to: from.to + (to.to - from.to) * e });
      if (k < 1) this.gliding = requestAnimationFrame(frame);
    };
    this.gliding = requestAnimationFrame(frame);
  }
  zoomBy(factor: number, at?: number, glide = true): void { const v = this.view(); this.show(zoom(v, at ?? (v.from + v.to) / 2, factor, this.length), glide); }
  showSpan(seconds: number): void {
    if (!seconds) { this.show({ from: 0, to: this.length }); return; }
    const v = this.view(), p = this.picked(), mid = p ? (p.enter + p.leave) / 2 : (v.from + v.to) / 2;
    this.show(fit({ from: mid - seconds / 2, to: mid + seconds / 2 }, this.length));
  }
  move(share: number): void { this.show(pan(this.view(), this.span() * share, this.length)); }
  toggleFull(): void {
    const el = this.scope()?.nativeElement;
    if (document.fullscreenElement) void document.exitFullscreen(); else void el?.requestFullscreen?.();
  }

  pick(row: PassRow | null, frame = true): void {
    this.picked.set(row);
    if (row && frame) this.show(fit({ from: row.enter - MARGIN, to: row.leave + MARGIN }, this.length));
  }
  /** The pass before or after the one picked, or the first one in sight. */
  step(by: number): void {
    const rows = this.shown(), at = this.picked() ? rows.indexOf(this.picked()!) : -1;
    const next = at < 0 ? rows.find(r => r.leave >= this.view().from) ?? rows[0] : rows[at + by];
    if (next) { this.pick(next); this.host.querySelector(`[data-pass="${next.enter}"]`)?.scrollIntoView({ block: 'nearest' }); }
  }

  down(e: PointerEvent): void {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    cancelAnimationFrame(this.gliding);
    this.drag = { x: e.clientX, view: this.view(), moved: false };
  }
  over(e: PointerEvent): void {
    if (this.drag) {
      const dx = e.clientX - this.drag.x;
      if (Math.abs(dx) > 3) this.drag.moved = true;
      if (this.drag.moved) this.view.set(pan(this.drag.view, -dx / this.plotWidth() * (this.drag.view.to - this.drag.view.from), this.length));
    }
    // A level stands for its whole second: the one that has started.
    this.hover.set(Math.min(this.length - 1, Math.floor(this.secondAt(e))));
    const box = this.chart()!.nativeElement.getBoundingClientRect(), x = e.clientX - box.left;
    this.pointer.set({ x, left: x > box.width - 230 });
  }
  up(e: PointerEvent): void {
    const drag = this.drag; this.drag = null;
    if (!drag || drag.moved) return;
    // A click on a pass picks it, without moving the view.
    const at = this.secondAt(e), on = this.rows().filter(r => r.enter <= at && at <= r.leave);
    if (on.length) this.pick(on.reduce((a, b) => Math.abs(b.loudest - at) < Math.abs(a.loudest - at) ? b : a), false);
  }
  key(e: KeyboardEvent): void {
    const done = ({
      ArrowLeft: () => this.move(e.shiftKey ? -.5 : -.1), ArrowRight: () => this.move(e.shiftKey ? .5 : .1),
      '+': () => this.zoomBy(1 / 1.5), '=': () => this.zoomBy(1 / 1.5), '-': () => this.zoomBy(1.5),
      Home: () => this.showSpan(0), '0': () => this.showSpan(0), Escape: () => this.pick(null),
      n: () => this.step(1), p: () => this.step(-1), f: () => this.toggleFull(),
    } as Record<string, () => void>)[e.key];
    if (done) { e.preventDefault(); done(); }
  }
  /** The strip under the chart: the view goes where the pointer is. */
  stripTo(e: PointerEvent): void {
    if (e.type === 'pointermove' && !(e.buttons & 1)) return;
    const box = this.strip()!.nativeElement.getBoundingClientRect(), mid = (e.clientX - box.left) / box.width * this.length, half = this.span() / 2;
    this.show(fit({ from: mid - half, to: mid + half }, this.length), false);
  }

  download(): void {
    const p = this.period(); if (!p) return;
    const lines = ['enter_local,leave_local,seconds,callsign,icao24,type,movement,distance_m,virtual_lamax,measured_max,background,gap_db,lag_s,state,longest_hole_s',
      ...this.rows().map(r => [this.clock(r.enter), this.clock(r.leave), r.leave - r.enter, r.callsign, r.icao24, r.type ?? '', r.kind ?? '', r.distanceM, r.virtualMax, r.measuredMax ?? '', r.background ?? '', r.gap ?? '', r.lag ?? '', r.state, r.hole].join(','))];
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
    link.download = `passes-${p.station}-${p.date}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  // ── Drawing ─────────────────────────────────────────────────────────────
  private colours(): Record<'ink' | 'soft' | 'grid' | 'raised' | 'card' | 'noise' | 'second' | 'line', string> {
    const css = getComputedStyle(this.scope()?.nativeElement ?? this.host), of = (n: string) => css.getPropertyValue(n).trim();
    return { ink: of('--ink'), soft: of('--soft'), grid: of('--grid'), raised: of('--raised'), card: of('--card'), noise: of('--noise'), second: of('--second'), line: of('--line') };
  }
  private ready(canvas: HTMLCanvasElement, height: number): CanvasRenderingContext2D {
    const ratio = window.devicePixelRatio || 1, w = this.width();
    canvas.width = w * ratio; canvas.height = height * ratio;
    const g = canvas.getContext('2d')!;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.font = '11px system-ui, sans-serif';
    return g;
  }

  private draw(): void {
    const canvas = this.chart()?.nativeElement, p = this.period(), v = this.view(), w = this.width(), HEIGHT = this.height();
    const measured = this.measured(), computedLevel = this.virtual(), picked = this.picked(), hover = this.hover(), rows = this.rows();
    const [showM, showV] = [this.showMeasured(), this.showVirtual()], [lo, hi] = this.axis();
    this.theme.theme();
    if (!canvas) return;
    const g = this.ready(canvas, HEIGHT), c = this.colours();
    const W = w - PAD.l - PAD.r, H = HEIGHT - PAD.t - PAD.b, span = v.to - v.from, floor = PAD.t + H;
    const x = (s: number) => PAD.l + (s - v.from) / span * W, y = (db: number) => PAD.t + (hi - db) / (hi - lo) * H;
    g.clearRect(0, 0, w, HEIGHT);
    if (!p) return;

    // Zones first, under everything: every pass faintly, the one picked more.
    g.save(); g.beginPath(); g.rect(PAD.l, PAD.t, W, H); g.clip();
    for (const r of rows) {
      if (r.leave < v.from || r.enter > v.to) continue;
      const [a, b] = [x(r.enter), Math.max(x(r.enter) + 1, x(r.leave))];
      const paint = g.createLinearGradient(0, PAD.t, 0, floor);
      g.globalAlpha = 1;
      if (r === picked) { paint.addColorStop(0, this.alpha(c.noise, .34)); paint.addColorStop(1, this.alpha(c.noise, .05)); }
      else { paint.addColorStop(0, this.alpha(c.soft, .16)); paint.addColorStop(1, this.alpha(c.soft, .03)); }
      g.fillStyle = paint; g.fillRect(a, PAD.t, b - a, H);
    }
    g.restore();

    // Axes
    g.lineWidth = 1; g.textBaseline = 'middle';
    for (let db = lo; db <= hi; db += 10) {
      g.strokeStyle = c.grid; g.beginPath(); g.moveTo(PAD.l, y(db) + .5); g.lineTo(PAD.l + W, y(db) + .5); g.stroke();
      g.fillStyle = c.soft; g.textAlign = 'right'; g.fillText(String(db), PAD.l - 8, y(db));
    }
    g.textAlign = 'left'; g.fillText('dB(A)', 4, 9);
    const stepS = timeStep(span, Math.max(3, Math.floor(W / 90))), format = stepS < 60 ? this.clockFormat() : this.shortFormat();
    g.textAlign = 'center'; g.textBaseline = 'top';
    // On whole local times: the days of this airport start on a whole hour.
    for (let s = Math.ceil(v.from / stepS) * stepS; s <= v.to; s += stepS) {
      g.strokeStyle = c.grid; g.beginPath(); g.moveTo(x(s) + .5, PAD.t); g.lineTo(x(s) + .5, floor + 4); g.stroke();
      g.fillStyle = c.soft; g.fillText(format.format((p.start + s) * 1000), Math.min(w - 24, Math.max(PAD.l + 14, x(s))), floor + 8);
    }

    g.save(); g.beginPath(); g.rect(PAD.l, PAD.t, W, H); g.clip();
    const cols = Math.max(1, Math.floor(W)), fine = span <= cols;
    /**
     * A level is that of its whole second, so it is drawn as a step from that second to the next one, never
     * as a slope between two seconds. `area`: filled down to the floor. `glow`: with a halo.
     */
    const trace = (series: Series, colour: string, width: number, area: boolean, glow: boolean) => {
      const under = g.createLinearGradient(0, PAD.t, 0, floor);
      under.addColorStop(0, this.alpha(colour, .42)); under.addColorStop(1, this.alpha(colour, .02));
      g.strokeStyle = colour; g.lineWidth = width; g.lineJoin = 'miter';
      g.beginPath();
      // The filled part is one shape for each stretch of seconds: no seam between two of them.
      const fill = new Path2D();
      let open = false, end = 0;
      const close = () => { if (open) { fill.lineTo(end, floor); fill.closePath(); } open = false; };
      if (fine) {
        for (let s = Math.max(0, Math.floor(v.from)); s <= Math.min(series.length - 1, Math.ceil(v.to)); s++) {
          const val = series[s];
          if (val !== val) { close(); continue; }
          const [a, b, top] = [x(s), x(s + 1), y(val)];
          if (open) { g.lineTo(a, top); fill.lineTo(a, top); } else { g.moveTo(a, top); fill.moveTo(a, floor); fill.lineTo(a, top); open = true; }
          g.lineTo(b, top); fill.lineTo(b, top); end = b;
        }
      } else {
        const { low, high } = columns(series, v.from, v.to, cols);
        for (let i = 0; i < cols; i++) {
          if (high[i] !== high[i]) { close(); continue; }
          const [a, top] = [PAD.l + i, y(high[i])];
          // Alone in its column, a pass would not show: it gets a stroke of its own height.
          if (!open && (i + 1 >= cols || high[i + 1] !== high[i + 1])) { g.moveTo(a + .5, top); g.lineTo(a + .5, Math.max(top + 3, y(low[i]))); continue; }
          if (open) { g.lineTo(a + .5, top); fill.lineTo(a + .5, top); } else { g.moveTo(a + .5, top); fill.moveTo(a + .5, floor); fill.lineTo(a + .5, top); open = true; }
          end = a + .5;
        }
      }
      close();
      if (area) { g.fillStyle = under; g.fill(fill); }
      // A halo only on a dark surface: on a light one it blurs the line.
      if (glow && this.theme.theme() === 'dark') { g.shadowColor = colour; g.shadowBlur = 10; }
      g.stroke();
      g.shadowBlur = 0;
    };
    if (measured && showM) trace(measured, c.noise, 1.4, true, false);
    if (computedLevel && showV) trace(computedLevel, c.second, 2.2, false, true);
    g.restore();

    if (picked && picked.leave >= v.from && picked.enter <= v.to) {
      const [xa, xb] = [x(picked.enter), x(picked.leave)];
      g.strokeStyle = c.ink; g.lineWidth = 1.5; g.setLineDash([]);
      for (const at of [xa, xb]) if (at >= PAD.l && at <= PAD.l + W) { g.beginPath(); g.moveTo(at, PAD.t - 6); g.lineTo(at, floor); g.stroke(); }
      // A flag at each end of the zone, outside it when there is room, so that they never cover the peak.
      g.font = '600 11px system-ui, sans-serif'; g.textBaseline = 'middle';
      const flag = (text: string, at: number, before: boolean) => {
        const wide = g.measureText(text).width + 14, left = before ? (at - wide >= PAD.l ? at - wide : at) : (at + wide <= w ? at : at - wide);
        if (at < PAD.l - 1 || at > PAD.l + W + 1) return;
        g.fillStyle = c.ink; g.beginPath(); g.roundRect(left, PAD.t - 26, wide, 20, 5); g.fill();
        g.fillStyle = c.card; g.textAlign = 'center'; g.fillText(text, left + wide / 2, PAD.t - 15.5);
      };
      flag(`▶ ${tr('In {0}', this.clock(picked.enter))}`, xa, true);
      flag(`${tr('Out {0}', this.clock(picked.leave))} ◀`, xb, false);
      g.font = '11px system-ui, sans-serif';
      // The two peaks that the list compares, each in the middle of its second.
      if (computedLevel && showV) this.dot(g, x(picked.loudest + .5), y(picked.virtualMax), c.second, c.card);
      if (measured && showM && picked.measuredAt != null) this.dot(g, x(picked.measuredAt + .5), y(picked.measuredMax!), c.noise, c.card);
    }

    if (hover != null && hover >= v.from - 1 && hover <= v.to) {
      // The second under the pointer, as wide as it is on the screen.
      const [a, b] = [Math.max(PAD.l, x(hover)), Math.min(PAD.l + W, x(hover + 1))];
      g.fillStyle = this.alpha(c.ink, .1); g.fillRect(a, PAD.t, Math.max(1, b - a), H);
      const mid = (a + b) / 2;
      if (measured && showM && measured[hover] === measured[hover]) this.dot(g, mid, y(measured[hover]), c.noise, c.card, 3.5);
      if (computedLevel && showV && computedLevel[hover] === computedLevel[hover]) this.dot(g, mid, y(computedLevel[hover]), c.second, c.card, 3.5);
    }
  }
  /** A colour of the page, #rrggbb, with some transparency. */
  private alpha(hex: string, a: number): string {
    const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16);
    return `rgba(${n >> 16 & 255}, ${n >> 8 & 255}, ${n & 255}, ${a})`;
  }
  private dot(g: CanvasRenderingContext2D, x: number, y: number, fill: string, ring: string, r = 4.5): void {
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fillStyle = fill; g.fill(); g.lineWidth = 2; g.strokeStyle = ring; g.stroke();
  }

  /** The whole day, with the part in view. */
  private drawStrip(): void {
    const canvas = this.strip()?.nativeElement, p = this.period(), v = this.view(), w = this.width(), measured = this.measured(), rows = this.rows(), [lo, hi] = this.axis();
    this.theme.theme();
    if (!canvas) return;
    const g = this.ready(canvas, STRIP), c = this.colours();
    g.clearRect(0, 0, w, STRIP);
    if (!p) return;
    const y = (db: number) => 4 + (hi - db) / (hi - lo) * (STRIP - 14);
    if (measured) {
      const { high } = columns(measured, 0, p.length, w);
      g.fillStyle = c.noise; g.globalAlpha = .55;
      for (let i = 0; i < w; i++) if (high[i] === high[i]) g.fillRect(i, y(high[i]), 1, STRIP - 8 - y(high[i]));
      g.globalAlpha = 1;
    }
    g.fillStyle = c.second;
    for (const r of rows) g.fillRect(r.loudest / p.length * w - 1, STRIP - 7, 2, 7);
    const [a, b] = [v.from / p.length * w, v.to / p.length * w];
    g.fillStyle = c.card; g.globalAlpha = .62; g.fillRect(0, 0, a, STRIP); g.fillRect(b, 0, w - b, STRIP); g.globalAlpha = 1;
    g.strokeStyle = c.ink; g.lineWidth = 1.5; g.strokeRect(Math.max(.75, a), .75, Math.max(3, b - a) - 1.5, STRIP - 1.5);
  }
}

import { fromServer } from '../shared/server-texts';
import { DecimalPipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { MeasureDay, MeasureHour, MeasureOverview, MeasureStationDay } from '../../../core/models/measure.models';
import { Station } from '../../../core/models/station.models';
import { aeroOf } from '../../../core/airport/aero-of-sheet';
import { AirportService } from '../../../core/services/airport.service';
import { AdminService } from '../../../core/services/admin.service';
import { ThemeService } from '../../../core/theme.service';
import { FeedState, LIVE_S, STATE_TEXT, WIND_LIMIT, bandPath, inside, localStamp, veils, bytes, compass, feedState, fieldOf, lasting, latestOf, levelAxis, linePath, rampStep, shareStep, short, spark, ticks } from './measure-figures';
import { locale, TextPipe, tr } from '../../../core/i18n/i18n';

const POLL_MS = 15_000, DAY_EVERY_S = 60;
type Sort = 'station' | 'leq' | 'coverage';

/** Follows the levels that collectors record from the real sound level meters of the airport: the reference of the validation. */
@Component({
  selector: 'app-admin-measures',
  standalone: true,
  imports: [DecimalPipe, RouterLink, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './measures.component.html',
  styleUrls: ['../_admin-shared.scss', './measures.component.scss'],
  host: { '[attr.data-look]': 'theme.theme()' },
})
export class AdminMeasuresComponent {
  private readonly api = inject(AdminService);
  private readonly airport = inject(AirportService);
  private readonly http = inject(HttpClient);
  readonly theme = inject(ThemeService);
  readonly canManage = inject(AuthService).hasPermission('Feature.ManagePublicVnp');
  readonly windLimit = WIND_LIMIT;
  readonly lasting = lasting;
  readonly bytes = bytes;
  readonly short = short;
  readonly compass = compass;

  readonly overview = signal<MeasureOverview | null>(null);
  readonly day = signal<MeasureDay | null>(null);
  readonly date = signal<string | null>(null);
  readonly picked = signal<number | null>(null);
  readonly hour = signal<MeasureHour | null>(null);
  readonly points = signal<Station[]>([]);
  readonly runway = signal<[number, number][] | null>(null);
  readonly error = signal('');
  readonly answer = signal<{ bad: boolean; text: string } | null>(null);
  readonly key = signal<string | null>(null);
  readonly copied = signal(false);
  readonly busy = signal(false);
  readonly sort = signal<Sort>('station');
  /** Seconds since 1970 on the clock of the server. */
  readonly now = signal(Date.now() / 1000);
  readonly hover = signal<number | null>(null);          // step of the day under the pointer
  readonly hoverCell = signal<{ station: number; bucket: number; x: number; y: number } | null>(null);
  readonly hoverSecond = signal<number | null>(null);
  private offset = 0;
  private dayAt = 0;
  private dayOf = '';

  constructor() {
    this.load();
    this.api.getStations().subscribe({ next: p => this.points.set(p), error: () => {} });
    const tick = setInterval(() => this.now.set(Date.now() / 1000 + this.offset), 1000);
    const poll = setInterval(() => { if (!document.hidden) this.load(); }, POLL_MS);
    inject(DestroyRef).onDestroy(() => { clearInterval(tick); clearInterval(poll); });
    // On a phone the menu scrolls sideways: this page is its last entry.
    const host = inject<ElementRef<HTMLElement>>(ElementRef);
    afterNextRender(() => host.nativeElement.querySelector('.admin-topbar__nav-link--active')?.scrollIntoView({ inline: 'end', block: 'nearest' }));
  }

  // ── Loading ───────────────────────────────────────────────────────────────

  load(): void {
    this.api.getMeasures().subscribe({
      next: o => {
        this.offset = o.now - Date.now() / 1000;
        this.overview.set(o); this.error.set(''); this.seedStop(o);
        if (!this.runway()) this.http.get<{ runways?: { pavement?: [number, number][] }[] }>(`aero/${o.airport.toLowerCase()}.json`)
          .subscribe({ next: a => this.runway.set(a.runways?.[0]?.pavement ?? null), error: () => this.runway.set(aeroOf(this.airport.active())?.runways[0]?.pavement ?? null) });
        const days = o.store.days, last = days.at(-1)?.date ?? null;
        if (!this.date() || !days.some(d => d.date === this.date())) this.date.set(last);
        const date = this.date();
        // The day shown is read again when it is the one still growing, once a minute at most.
        if (date && (date !== this.dayOf || (date === last && (o.store.lastAt ?? 0) - this.dayAt >= DAY_EVERY_S))) this.loadDay(date, o.store.lastAt ?? 0);
        if (!date) this.day.set(null);
      },
      error: e => this.error.set(e?.status === 0 ? tr('The server does not answer.') : tr('The measures cannot be read ({0}).', e?.status ?? '?')),
    });
  }

  private loadDay(date: string, lastAt: number): void {
    this.dayOf = date; this.dayAt = lastAt;
    this.api.getMeasureDay(date).subscribe({
      next: d => {
        if (this.date() !== d.date) return;
        this.day.set(d);
        if (!d.stations.some(s => s.station === this.picked())) this.picked.set(d.stations[0]?.station ?? null);
        const h = this.hour();
        if (h && (h.start < d.start || h.start >= d.end || h.station !== this.picked())) this.hour.set(null);
      },
      error: () => { if (this.date() === date) this.day.set(null); },
    });
  }

  showDay(date: string): void {
    if (date === this.date()) return;
    this.date.set(date); this.day.set(null); this.hour.set(null); this.hover.set(null);
    this.loadDay(date, this.overview()?.store.lastAt ?? 0);
  }

  pick(station: number): void {
    if (station === this.picked()) return;
    this.picked.set(station);
    const h = this.hour();
    if (h) this.showHour(h.start / 3600);
  }

  showHour(hour: number): void {
    const station = this.picked(), d = this.day();
    if (station == null || !d || hour * 3600 + 3600 <= d.start || hour * 3600 >= d.end) return;
    this.hoverSecond.set(null);
    this.api.getMeasureHour(station, hour).subscribe({
      next: h => this.hour.set(h),
      error: () => this.hour.set({ station, start: hour * 3600, levels: [] }),
    });
  }

  // ── State of the feed ─────────────────────────────────────────────────────

  readonly zone = computed(() => this.overview()?.timezone ?? 'UTC');
  private readonly clockFormat = computed(() => new Intl.DateTimeFormat(locale(), { timeZone: this.zone(), hour: '2-digit', minute: '2-digit' }));
  private readonly secondFormat = computed(() => new Intl.DateTimeFormat(locale(), { timeZone: this.zone(), hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  private readonly dateFormat = computed(() => new Intl.DateTimeFormat(locale(), { timeZone: this.zone(), weekday: 'short', day: 'numeric', month: 'short' }));
  clock(unix: number): string { return this.clockFormat().format(unix * 1000); }
  clockS(unix: number): string { return this.secondFormat().format(unix * 1000); }
  dayName(date: string): string { return this.dateFormat().format(new Date(`${date}T12:00:00Z`)); }
  agoOf(iso: string): string { return lasting(this.now() - Date.parse(iso) / 1000); }

  readonly state = computed<FeedState>(() => feedState(this.overview()?.store.lastAt, this.now(), this.running()));

  // ── Campaign ──────────────────────────────────────────────────────────────

  /** Whether measures are recorded now. The server says so at each reading; between two, the stop time is watched here. */
  readonly running = computed(() => { const c = this.overview()?.campaign; return !c || (c.running && (c.until == null || this.now() < c.until)); });
  readonly campaign = computed(() => {
    const o = this.overview();
    if (!o) return null;
    const c = o.campaign, now = this.now(), running = this.running(), from = c.from || o.store.firstAt || null;
    return {
      running, open: c.until == null, until: c.until, from,
      left: running && c.until != null ? c.until - now : null, since: !running && c.until != null ? now - c.until : null,
      done: running && c.until != null && from != null && c.until > from ? Math.min(100, Math.max(0, (now - from) / (c.until - from) * 100)) : null,
      past: o.campaigns.map(x => ({ ...x, from: x.from || o.store.firstAt || x.from, runs: running && x === o.campaigns[0] })),
    };
  });
  /** What the field of the stop time holds: the present stop time, or the end of tomorrow at the airport. */
  readonly stopAt = signal('');
  private stopSeeded = false;
  when(unix: number): string { return `${this.dayName(localStamp(unix, this.zone()).slice(0, 10))}, ${this.clock(unix)}`; }
  private seedStop(o: MeasureOverview): void {
    if (this.stopSeeded) return;
    this.stopSeeded = true;
    const until = o.campaign.running && o.campaign.until ? o.campaign.until : null;
    this.stopAt.set(until ? localStamp(until, o.timezone) : `${localStamp(o.now + 2 * 86400, o.timezone).slice(0, 10)}T00:00`);
  }
  setStop(): void {
    const at = this.stopAt();
    if (!at) return;
    this.busy.set(true);
    this.api.setMeasureCampaign(at).subscribe({
      next: c => { this.busy.set(false); this.answer.set({ bad: false, text: tr('Measures are recorded until {0}.', this.when(c.until)) }); this.load(); },
      error: e => { this.busy.set(false); this.answer.set({ bad: true, text: fromServer(e?.error?.detail) ?? (e?.status === 403 ? tr('Your account may not manage the public stations.') : tr('The stop time could not be set ({0}).', e?.status ?? '?')) }); },
    });
  }
  stopNow(): void {
    if (!confirm(tr('Nothing more will be kept and the collectors will stop listening within a minute. Stop the campaign now?'))) return;
    this.api.stopMeasureCampaign().subscribe({ next: () => { this.answer.set({ bad: false, text: tr('Campaign stopped.') }); this.load(); }, error: e => this.say(e, tr('The campaign could not be stopped')) });
  }
  readonly stateText = computed(() => STATE_TEXT[this.state()]);
  readonly age = computed(() => { const at = this.overview()?.store.lastAt; return at == null ? null : Math.max(0, this.now() - at); });
  readonly latest = computed(() => latestOf(this.overview()?.store.latest ?? []));
  readonly heard = computed(() => (this.overview()?.store.latest ?? []).filter(l => this.now() - l.at <= LIVE_S).length);
  readonly today = computed(() => this.overview()?.store.days.at(-1) ?? null);
  readonly full = computed(() => { const s = this.overview()?.store; return s ? Math.min(1, s.bytes / Math.max(1, s.maxBytes)) : 0; });
  readonly collectors = computed(() => (this.overview()?.collectors ?? []).map(c => {
    const age = this.now() - Date.parse(c.lastUtc) / 1000;
    return { ...c, age, state: (age <= LIVE_S ? 'live' : age <= 1800 ? 'late' : 'stopped') as FeedState, kept: c.lines ? c.accepted / c.lines : 0 };
  }));
  readonly alive = computed(() => this.collectors().filter(c => c.state === 'live').length);

  nameOf(station: number): string { return this.points().find(p => p.id === `F${station}`)?.name ?? tr('No virtual station at this meter'); }
  hasTwin(station: number): boolean { return this.points().some(p => p.id === `F${station}`); }

  // ── Where the meters stand ────────────────────────────────────────────────

  readonly field = computed(() => {
    const o = this.overview();
    const f = fieldOf(o?.store.stations ?? [], this.points(), this.runway());
    const latest = this.latest(), now = this.now();
    return {
      ...f,
      places: f.places.map(p => {
        const l = latest.get(p.id), fresh = !!l && now - l.at <= LIVE_S;
        return { ...p, level: l?.level ?? null, fresh, step: l ? rampStep(l.level) : 0, r: 17.5, dark: !!l && fresh && rampStep(l.level) >= 3 };
      }),
      apart: (o?.store.stations ?? []).filter(id => !f.places.some(p => p.id === id)).map(id => ({ id, level: latest.get(id)?.level ?? null })),
    };
  });

  // ── The day ───────────────────────────────────────────────────────────────

  /** Marks of the hours under a chart of the day. */
  readonly hours = computed(() => {
    const d = this.day();
    if (!d) return [];
    const length = d.end - d.start;
    return Array.from({ length: Math.floor(length / 10800) + 1 }, (_, i) => ({ at: i * 10800 / length * 100, text: String(i * 3 % 24).padStart(2, '0'), minor: i % 2 === 1 }));
  });
  /** Evening and night of the day, as shares of its length (07:00, 19:00, 23:00 local time). */
  readonly periods = computed(() => {
    const d = this.day();
    if (!d) return [];
    const length = d.end - d.start, at = (h: number) => Math.min(100, h * 3600 / length * 100);
    return [{ kind: 'night', from: 0, to: at(7) }, { kind: 'evening', from: at(19), to: at(23) }, { kind: 'night', from: at(23), to: 100 }];
  });
  /** Times of the day when nothing was to be recorded: before the first measure, outside the campaigns, or not reached yet. */
  readonly veils = computed(() => {
    const d = this.day();
    if (!d) return [];
    const list = veils(d.ranges, d.start, d.end), later = this.running() && this.now() < d.end;
    return list.map((v, i) => ({ ...v, text: v.width < 6 ? '' : i === list.length - 1 && v.from + v.width > 99.9 && later ? tr('not yet') : tr('not recorded'), right: v.from + v.width > 50 }));
  });

  readonly sorted = computed(() => {
    const list = [...(this.day()?.stations ?? [])], by = this.sort();
    return by === 'leq' ? list.sort((a, b) => (b.leq ?? 0) - (a.leq ?? 0)) : by === 'coverage' ? list.sort((a, b) => a.coverage - b.coverage) : list;
  });

  /** Completeness: one row per meter, runs of five-minute steps with the same share received. */
  readonly heat = computed(() => {
    const d = this.day();
    if (!d) return [];
    const heardUntil = Math.ceil((d.until - d.start) / d.bucket), first = Math.floor((d.from - d.start) / d.bucket);
    return d.stations.map(s => {
      const runs: { x: number; w: number; step: number }[] = [];
      for (let i = first; i < heardUntil; i++) {
        const span = this.spanOf(d, i);
        if (span === 0) continue;                                 // nothing was to be recorded: not a hole
        const step = shareStep(s.bucketSeconds[i] / span), last = runs.at(-1);
        if (last && last.step === step && last.x + last.w === i) last.w++; else runs.push({ x: i, w: 1, step });
      }
      return { station: s.station, coverage: s.coverage, runs };
    });
  });
  /** Seconds of a step that were to be received: none before the recording began, nor after the last second heard. */
  private spanOf(d: MeasureDay, bucket: number): number {
    const from = d.start + bucket * d.bucket;
    return inside(d.ranges, from, from + d.bucket);
  }
  readonly buckets = computed(() => { const d = this.day(); return d ? Math.ceil((d.end - d.start) / d.bucket) : 288; });

  readonly cellTip = computed(() => {
    const c = this.hoverCell(), d = this.day();
    const s = c && d?.stations.find(x => x.station === c.station);
    if (!c || !d || !s) return null;
    const from = d.start + c.bucket * d.bucket, span = this.spanOf(d, c.bucket);
    return { x: c.x, y: c.y, station: c.station, time: `${this.clock(from)}–${this.clock(from + d.bucket)}`, seconds: s.bucketSeconds[c.bucket], span, leq: s.bucketLeq[c.bucket],
      outside: span > 0 ? '' : from >= d.until && this.running() && this.now() < d.end ? tr('Not yet reached') : tr('Nothing was to be recorded') };
  });

  moveHeat(event: PointerEvent, station: number): void {
    const box = (event.currentTarget as Element).getBoundingClientRect(), wrap = (event.currentTarget as Element).closest('.heat')!.getBoundingClientRect();
    const bucket = Math.max(0, Math.min(this.buckets() - 1, Math.floor((event.clientX - box.left) / box.width * this.buckets())));
    this.hoverCell.set({ station, bucket, x: (event.clientX - wrap.left) / wrap.width * 100, y: box.top - wrap.top });
  }

  readonly chosen = computed<MeasureStationDay | null>(() => this.day()?.stations.find(s => s.station === this.picked()) ?? null);

  readonly chart = computed(() => {
    const s = this.chosen();
    if (!s) return null;
    const axis = levelAxis([...s.bucketMin, ...s.bucketMax]);
    return {
      axis, ticks: ticks(axis).map(v => ({ v, at: (v - axis[0]) / (axis[1] - axis[0]) * 100 })),
      band: bandPath(s.bucketMin, s.bucketMax, axis), leq: linePath(s.bucketLeq, axis), max: linePath(s.bucketMax, axis),
    };
  });

  readonly tip = computed(() => {
    const i = this.hover(), d = this.day(), s = this.chosen(), c = this.chart();
    if (i == null || !d || !s || !c) return null;
    const from = d.start + i * d.bucket, leq = s.bucketLeq[i];
    return {
      at: i / Math.max(1, s.bucketLeq.length - 1) * 100, time: `${this.clock(from)}–${this.clock(from + d.bucket)}`, leq, max: s.bucketMax[i], min: s.bucketMin[i], seconds: s.bucketSeconds[i],
      y: leq == null ? null : 100 - (leq - c.axis[0]) / (c.axis[1] - c.axis[0]) * 100,
      wind: d.weather?.wind[i] ?? null,
    };
  });

  /** Step of the day under the pointer, or under the finger. */
  move(event: PointerEvent): void {
    const box = (event.currentTarget as Element).getBoundingClientRect(), n = this.buckets();
    this.hover.set(Math.max(0, Math.min(n - 1, Math.round((event.clientX - box.left) / box.width * (n - 1)))));
  }
  openHover(): void {
    const i = this.hover(), d = this.day();
    if (i != null && d) this.showHour(Math.floor((d.start + i * d.bucket) / 3600));
  }
  /** The hour with the loudest second of the meter shown. */
  openLoudest(): void { const at = this.chosen()?.maxAt; if (at != null) this.showHour(Math.floor(at / 3600)); }

  // ── One hour, second by second ────────────────────────────────────────────

  readonly trace = computed(() => {
    const h = this.hour();
    if (!h) return null;
    const axis = levelAxis(h.levels), got = h.levels.filter(v => v != null).length;
    return {
      start: h.start, station: h.station, got, axis, ticks: ticks(axis).map(v => ({ v, at: (v - axis[0]) / (axis[1] - axis[0]) * 100 })),
      path: linePath(h.levels, axis, 3600), title: `${this.clock(h.start)}–${this.clock(h.start + 3600)}`,
      marks: [0, 10, 20, 30, 40, 50, 60].map(m => ({ at: m / 60 * 100, text: this.clock(h.start + m * 60), minor: m % 20 !== 0 })),
    };
  });
  readonly secondTip = computed(() => {
    const i = this.hoverSecond(), h = this.hour(), t = this.trace();
    if (i == null || !h || !t) return null;
    const v = h.levels[i] ?? null;
    return { at: i / 3599 * 100, time: this.clockS(h.start + i), level: v, y: v == null ? null : 100 - (v - t.axis[0]) / (t.axis[1] - t.axis[0]) * 100 };
  });
  moveSecond(event: PointerEvent): void {
    const box = (event.currentTarget as Element).getBoundingClientRect();
    this.hoverSecond.set(Math.max(0, Math.min(3599, Math.round((event.clientX - box.left) / box.width * 3599))));
  }
  stepHour(by: number): void { const h = this.hour(); if (h) this.showHour(h.start / 3600 + by); }

  // ── Every meter side by side ──────────────────────────────────────────────

  readonly cards = computed(() => {
    const d = this.day();
    if (!d) return [];
    const axis = levelAxis(d.stations.flatMap(s => s.bucketLeq)), latest = this.latest(), now = this.now();
    // The line covers what was to be received: a day that just began is not a dot in a corner.
    const first = Math.floor((d.from - d.start) / d.bucket), last = Math.max(first + 2, Math.ceil((d.until - d.start) / d.bucket));
    return this.sorted().map(s => {
      const l = latest.get(s.station);
      return { ...s, name: this.nameOf(s.station), twin: this.hasTwin(s.station), spark: spark(s.bucketLeq.slice(first, last), axis), last: l?.level ?? null, fresh: !!l && now - l.at <= LIVE_S, step: s.leq == null ? 0 : rampStep(s.leq) };
    });
  });

  /** From the background (L90) to the loud moments (L10), with the average and the loudest second. */
  readonly ranges = computed(() => {
    const list = this.sorted().filter(s => s.leq != null);
    if (list.length === 0) return null;
    const axis = levelAxis(list.flatMap(s => [s.l90, s.max])), at = (v: number | null) => v == null ? 0 : (v - axis[0]) / (axis[1] - axis[0]) * 100;
    return { axis, ticks: ticks(axis).map(v => ({ v, at: at(v) })), rows: list.map(s => ({ station: s.station, l90: s.l90, l10: s.l10, leq: s.leq, max: s.max, from: at(s.l90), to: at(s.l10), mean: at(s.leq), top: at(s.max) })) };
  });

  readonly histogram = computed(() => {
    const h = this.day()?.histogram;
    if (!h) return null;
    const first = Math.max(0, h.findIndex(n => n > 0)), last = h.length - 1 - [...h].reverse().findIndex(n => n > 0);
    if (last < first) return null;
    const lo = Math.floor((first + 20) / 5) * 5, hi = Math.ceil((last + 21) / 5) * 5, total = h.reduce((a, b) => a + b, 0), top = Math.max(...h);
    const bars = Array.from({ length: hi - lo }, (_, i) => { const n = h[lo - 20 + i] ?? 0; return { db: lo + i, n, share: n / total, height: n / top * 100 }; });
    return { lo, hi, bars, total, marks: bars.filter(b => b.db % 10 === 0).map(b => ({ at: (b.db - lo) / (hi - lo) * 100, text: `${b.db}` })) };
  });

  // ── Weather at the mast ───────────────────────────────────────────────────

  readonly weather = computed(() => {
    const w = this.day()?.weather;
    if (!w) return null;
    const lastOf = (values: (number | null)[]) => { for (let i = values.length - 1; i >= 0; i--) if (values[i] != null) return values[i]; return null; };
    const top = Math.max(8, Math.ceil(Math.max(0, ...w.wind.map(v => v ?? 0)) / 2) * 2), axis: [number, number] = [0, top];
    const steps = w.wind.filter(v => v != null).length, windy = w.wind.filter(v => v != null && v > WIND_LIMIT).length, wet = w.rain.filter(v => v != null && v > 0).length;
    return {
      station: w.station, axis, ticks: ticks(axis, 2).map(v => ({ v, at: v / top * 100 })), wind: linePath(w.wind, axis), limit: WIND_LIMIT / top * 100,
      now: { wind: lastOf(w.wind), direction: lastOf(w.direction), temperature: lastOf(w.temperature), pressure: lastOf(w.pressure), humidity: lastOf(w.humidity), rain: lastOf(w.rain) },
      windy: steps ? windy / steps : 0, wet: steps ? wet / steps : 0, usable: steps ? 1 - w.wind.filter((v, i) => v != null && (v > WIND_LIMIT || (w.rain[i] ?? 0) > 0)).length / steps : 0,
    };
  });

  // ── Key of the collectors, files ──────────────────────────────────────────

  newKey(): void {
    if (this.overview()?.keyCreatedUtc && !confirm(tr('The present key will stop working at once: every collector must be given the new one. Make a new key?'))) return;
    this.busy.set(true);
    this.api.newMeasureKey().subscribe({
      next: k => { this.key.set(k.key); this.copied.set(false); this.busy.set(false); this.answer.set(null); this.load(); },
      error: e => { this.busy.set(false); this.say(e, tr('The key could not be made')); },
    });
  }
  removeKey(): void {
    if (!confirm(tr('No collector will be able to send any more. Remove the key?'))) return;
    this.api.removeMeasureKey().subscribe({ next: () => { this.key.set(null); this.answer.set({ bad: false, text: tr('Key removed.') }); this.load(); }, error: e => this.say(e, tr('The key could not be removed')) });
  }
  copyKey(): void { const k = this.key(); if (k) navigator.clipboard?.writeText(k).then(() => this.copied.set(true), () => {}); }

  download(station: number): void {
    const date = this.date();
    if (!date) return;
    this.api.getMeasureCsv(station, date).subscribe({
      next: file => {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(file); link.download = `${this.overview()?.airport ?? 'measures'}-${station}-${date}.csv`;
        link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
      },
      error: e => this.say(e, tr('The file could not be made')),
    });
  }
  removeDay(): void {
    const date = this.date();
    if (!date || !confirm(tr('Remove every measure of {0}? This cannot be undone.', this.dayName(date)))) return;
    this.api.removeMeasureDay(date).subscribe({
      next: () => { this.answer.set({ bad: false, text: `${this.dayName(date)} removed.` }); this.date.set(null); this.day.set(null); this.hour.set(null); this.dayOf = ''; this.load(); },
      error: e => this.say(e, tr('The day could not be removed')),
    });
  }
  private say(e: { status?: number }, text: string): void {
    this.answer.set({ bad: true, text: e?.status === 403 ? `${text}. ${tr('Your account may not manage the public stations.')}` : `${text} (${e?.status ?? '?'}).` });
  }
}

import { DatePipe, DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { NightAsk, NightCell, NightDay, NightOverview, NightRun, NightRuns, NoiseShare, RunRequest } from '../../../core/models/night.models';
import { AdminService } from '../../../core/services/admin.service';
import { ThemeService } from '../../../core/theme.service';
import { AirportReportComponent } from '../report/airport-report.component';
import { Choice, Dot, LDEN_STEPS, PASS_STEPS, barsOf, dotsOf, extend, fitOf, lasting, metarOf, progressOf, stepOf, strength } from './night-figures';

const FAST = 2_000, SLOW = 30_000;
/** Measured on Azure: 510 days of a station in 11 minutes. */
const STATION_DAY_S = 1.3, FLIGHT_DAY_S = 300;
/** Same as NightConsoleService.MaxFlightDays. */
const MAX_FLIGHT_DAYS = 3;
const PLOT = { w: 520, h: 350, left: 42, right: 14, top: 14, bottom: 34 };

/** Console of the work done every night by the agent on Azure: what is there, what made the noise, and what to run again. */
@Component({
  selector: 'app-admin-nights',
  standalone: true,
  imports: [AirportReportComponent, DatePipe, DecimalPipe, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './nights.component.html',
  styleUrls: ['../_admin-shared.scss', './nights.component.scss'],
  host: { '[attr.data-look]': 'theme.theme()' },
})
export class AdminNightsComponent {
  private readonly api  = inject(AdminService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly theme  = inject(ThemeService);
  readonly canAsk = inject(AuthService).hasPermission('Feature.ManagePublicVnp');

  readonly reporting = signal(false);
  readonly period   = signal(30);
  readonly overview = signal<NightOverview | null>(null);
  readonly runs     = signal<NightRuns | null>(null);
  readonly error    = signal('');
  readonly runsError = signal('');
  readonly now      = signal(Date.now());

  // ── Completion ────────────────────────────────────────────────────────────
  readonly missing = computed(() => {
    const o = this.overview();
    return o ? o.days.reduce((sum, d) => sum + o.stations.length - d.stations, 0) : 0;
  });
  readonly daysWithoutFlights = computed(() => this.overview()?.days.filter(d => !d.saved).length ?? 0);
  readonly percent = computed(() => {
    const c = this.overview()?.completion ?? 0;
    return c < 1 ? Math.min(99.9, Math.floor(c * 1000) / 10) : 100;       // never 100 % when something is missing
  });
  readonly flights = computed(() => this.overview()?.days.reduce((s, d) => s + d.flights, 0) ?? 0);

  // ── Tracks ────────────────────────────────────────────────────────────────
  readonly tracks = computed(() => {
    const days = this.overview()?.days ?? [], short = days.filter(d => d.missing > 0);
    return {
      days: short.length, aircraft: short.reduce((s, d) => s + d.missing, 0), rebuilt: days.reduce((s, d) => s + (d.rebuilt ?? 0), 0),
      worst: short.reduce<(typeof days)[number] | null>((w, d) => !w || d.missing >= w.missing ? d : w, null),
      old: short.filter(d => d.rebuilt == null).length,
    };
  });
  tracksOf(d: NightDay): string {
    const all = [`${d.date}: ${d.flights} flights`];
    if (!d.saved) all.push('not all saved');
    if (d.missing) all.push(`${d.missing} aircraft without a track${d.rebuilt == null ? ': read the flights again to rebuild them' : ', too few positions to rebuild them'}`);
    if (d.rebuilt) all.push(`${d.rebuilt} rebuilt`);
    return all.join(' · ');
  }

  // ── Runs ──────────────────────────────────────────────────────────────────
  readonly active  = computed(() => this.runs()?.runs.find(r => r.run.state === 'Running' && !r.cut)?.run ?? null);
  readonly waiting = computed(() => this.active() ? null : this.runs()?.waiting[0] ?? null);
  readonly busy    = computed(() => !!this.active() || !!this.waiting());
  readonly last    = computed(() => this.runs()?.runs.find(r => r.run.endUtc) ?? null);
  readonly nextIn  = computed(() => { const r = this.runs(); return r ? lasting((Date.parse(r.nextUtc) - this.now()) / 1000) : '–'; });
  readonly quota   = computed(() => { const r = this.runs(); return r ? r.gbSeconds / r.freeGbSeconds : 0; });
  readonly live    = signal<NightRun | null>(null);
  readonly opened  = signal<NightRun | null>(null);
  readonly onlyBad = signal(false);
  readonly history = computed(() => (this.runs()?.runs ?? []).filter(r => !this.onlyBad() || r.cut || r.run.state === 'Failed'));

  // ── Matrix ────────────────────────────────────────────────────────────────
  readonly show    = signal<'lden' | 'passes'>('lden');
  readonly gaps    = signal(false);
  readonly legend  = computed(() => {
    const steps = this.show() === 'lden' ? LDEN_STEPS : PASS_STEPS;
    return steps.map((s, i) => i === 0 ? (this.show() === 'lden' ? '< 45' : '0') : i === steps.length - 1 ? `≥ ${s}` : `${s}–${steps[i + 1] - (this.show() === 'lden' ? 0 : 1)}`);
  });
  readonly stations = computed(() => (this.overview()?.stations ?? []).filter(s => !this.gaps() || s.days.some(d => !d)));
  readonly choice  = signal<Choice | null>(null);
  readonly focus   = signal<[number, number]>([0, 0]);
  readonly sure    = signal(false);
  readonly sending = signal(false);
  readonly answer  = signal<{ text: string; bad: boolean } | null>(null);
  readonly chosen  = computed(() => {
    const c = this.choice(), o = this.overview();
    if (!c || !o) return null;
    const days = c.to - c.from + 1, stations = c.station ? 1 : o.stations.length;
    const cell = c.station && days === 1 ? o.stations.find(s => s.id === c.station)?.days[c.from] ?? null : null;
    return {
      from: o.days[c.from].date, to: o.days[c.to].date, days, station: o.stations.find(s => s.id === c.station) ?? null, cell,
      day: days === 1 ? o.days[c.from] : null, saved: o.days.slice(c.from, c.to + 1).every(d => d.saved),
      time: lasting(days * stations * STATION_DAY_S), flightTime: lasting(days * FLIGHT_DAY_S), tooLong: days > MAX_FLIGHT_DAYS,
    };
  });

  // ── Weather ───────────────────────────────────────────────────────────────
  readonly metars = computed(() => { const o = this.overview(); return o ? o.days.map(d => ({ date: d.date, saved: d.saved, ...metarOf(d, o.timezone) })) : []; });
  readonly metar  = computed(() => {
    const sum = (pick: (d: { expected: number; received: number; whole: number }) => number) => this.metars().reduce((s, d) => s + pick(d), 0);
    const expected = sum(d => d.expected), whole = sum(d => d.whole), received = sum(d => d.received);
    return { expected, received, whole, percent: whole < expected ? Math.min(99.9, Math.floor(whole / expected * 1000) / 10) : 100, days: this.metars().filter(d => d.whole < d.expected).length };
  });
  private readonly metarPick = signal<string | null>(null);
  /** The day clicked, else the one that lacks the most, else the last one. */
  readonly metarDay = computed(() => {
    const all = this.metars();
    return all.find(d => d.date === this.metarPick()) ?? all.reduce<(typeof all)[number] | null>((worst, d) => !worst || d.whole / d.expected <= worst.whole / worst.expected ? d : worst, null);
  });
  showMetar(date: string): void { this.metarPick.set(date); }
  /** The archives are saved by UTC day: the first hours of a day at the airport belong to the one before. */
  repairMetar(): void {
    const o = this.overview(), day = this.metarDay();
    if (!o || !day?.gaps.length) return;
    const index = (utc: number) => clamp(o.days.findIndex(d => d.date === new Date(utc * 1000).toISOString().slice(0, 10)), o.days.length);
    this.answer.set(null); this.sure.set(false);
    this.choice.set({ station: null, from: index(day.gaps[0].fromUtc), to: index(day.gaps[day.gaps.length - 1].toUtc - 1) });
  }

  // ── What makes the noise ──────────────────────────────────────────────────
  readonly by      = signal<'types' | 'airlines' | 'kinds'>('types');
  readonly bars    = computed(() => { const o = this.overview(); return o ? barsOf(o.links[this.by()] as NoiseShare[], 9) : []; });
  readonly barMax  = computed(() => Math.max(0.01, ...this.bars().flatMap(b => [b.noise, b.traffic])));
  readonly lead    = computed(() => {
    const known = this.bars().filter(b => b.passes > 0 && !/^\d+ others$|^Unknown$/.test(b.name));
    return known.length ? { ...known[0], ratio: known[0].traffic ? known[0].noise / known[0].traffic : null } : null;
  });
  readonly hours   = computed(() => {
    const hours = this.overview()?.links.hours ?? [];
    const top = (pick: (h: { flights: number; energy: number }) => number) => Math.max(1e-9, ...hours.map(pick));
    const flights = top(h => h.flights), energy = top(h => h.energy), all = hours.reduce((s, h) => s + h.energy, 0) || 1;
    return hours.map((h, i) => ({ hour: i, flights: h.flights, tall: h.flights / flights, loud: h.energy / energy, share: h.energy / all, part: i >= 23 || i < 7 ? 'night' : i >= 19 ? 'evening' : 'day' }));
  });
  readonly nightShare = computed(() => this.hours().filter(h => h.part === 'night').reduce((s, h) => s + h.share, 0));

  readonly plot       = PLOT;
  readonly at         = signal<string | null>(null);
  readonly hovered    = signal<(Dot & { x: number; y: number }) | null>(null);
  readonly scatter    = computed(() => {
    const o = this.overview();
    const dots = o ? dotsOf(o, this.at()) : [], fit = fitOf(dots);
    if (!dots.length) return null;
    const [x0, x1] = span(dots.map(d => d.passes), 1), [y0, y1] = span(dots.map(d => d.lden), 2);
    const x = (v: number) => PLOT.left + (v - x0) / (x1 - x0) * (PLOT.w - PLOT.left - PLOT.right);
    const y = (v: number) => PLOT.h - PLOT.bottom - (v - y0) / (y1 - y0) * (PLOT.h - PLOT.top - PLOT.bottom);
    const [a, b] = [Math.min(...dots.map(d => d.passes)), Math.max(...dots.map(d => d.passes))];
    return {
      fit, dots: dots.map(d => ({ ...d, x: x(d.passes), y: y(d.lden) })),
      line: fit && { x1: x(a), y1: y(fit.start + fit.slope * a), x2: x(b), y2: y(fit.start + fit.slope * b) },
      xs: ticks(x0, x1).map(v => ({ v, at: x(v) })), ys: ticks(y0, y1).map(v => ({ v, at: y(v) })),
    };
  });

  readonly lasting = lasting; readonly strength = strength; readonly progressOf = progressOf;
  private ended: string | null | undefined;
  private timer?: ReturnType<typeof setTimeout>;
  private gone = false;

  constructor() {
    const clock = setInterval(() => this.now.set(Date.now()), 1000);
    inject(DestroyRef).onDestroy(() => { this.gone = true; clearInterval(clock); clearTimeout(this.timer); });
    this.follow();
    this.load();
  }

  load(): void {
    const days = this.period();
    this.api.getNights(days).subscribe({
      next:  o => { if (days === this.period()) { this.overview.set(o); this.error.set(''); } },
      error: e => this.error.set(told(e, 'The nights could not be loaded.')),
    });
  }

  setPeriod(days: number): void { this.period.set(days); this.clear(); this.focus.set([0, 0]); this.load(); }

  /** Often while something runs, seldom otherwise. */
  private follow(): void {
    clearTimeout(this.timer);
    const again = () => { if (!this.gone) this.timer = setTimeout(() => document.hidden ? again() : this.follow(), this.busy() ? FAST : SLOW); };
    this.api.getNightRuns().subscribe({
      next: r => {
        this.runs.set(r); this.runsError.set('');
        const run = this.active();
        if (run) this.api.getNightRun(run.id).subscribe({ next: full => this.live.set(full), error: () => { /* at the next look */ } });
        const ended = r.runs.find(x => x.run.endUtc)?.run ?? null;
        if (this.ended !== undefined && ended && ended.id !== this.ended) this.finished(ended);
        this.ended = ended?.id ?? null;
        again();
      },
      error: e => { this.runsError.set(told(e, 'The journal of the runs could not be read.')); again(); },
    });
  }

  private finished(run: NightRun): void {
    this.live.set(null);
    this.load();
    const bad = run.state === 'Failed';
    this.answer.set({ bad, text: bad ? 'The run ended with errors: open it in the journal below.' : `Done in ${this.lengthOf(run)}. The figures are up to date.` });
  }

  // ── Choosing ──────────────────────────────────────────────────────────────
  pick(day: number, station: string | null, event?: MouseEvent): void {
    const same = this.choice();
    this.answer.set(null); this.sure.set(false);
    if (!event?.shiftKey && same?.station === station && same.from === day && same.to === day) { this.choice.set(null); return; }
    this.choice.set(extend(event?.shiftKey ? same : null, day, station));
  }
  pickStation(station: string): void {
    this.answer.set(null); this.sure.set(false);
    this.choice.set({ station, from: 0, to: this.overview()!.days.length - 1 });
  }
  clear(): void { this.choice.set(null); this.sure.set(false); }
  isChosen(day: number, station: string | null): boolean {
    const c = this.choice();
    return !!c && day >= c.from && day <= c.to && (!c.station || c.station === station);
  }

  move(event: KeyboardEvent, row: number, day: number): void {
    const step = ({ ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] } as Record<string, number[]>)[event.key];
    if (event.key === 'Escape') this.clear();
    if (!step) return;
    event.preventDefault();
    const r = clamp(row + step[0], this.stations().length), d = clamp(day + step[1], this.overview()!.days.length);
    this.focus.set([r, d]);
    this.host.nativeElement.querySelector<HTMLElement>(`[data-cell="${r}-${d}"]`)?.focus();
  }
  /** The one cell that the Tab key reaches. */
  tabOf(row: number, day: number): number {
    const [r, d] = this.focus();
    return Math.min(r, this.stations().length - 1) === row && d === day ? 0 : -1;
  }

  stepOf(cell: NightCell): number | null {
    if (this.show() === 'passes') return stepOf(cell.passes, PASS_STEPS);
    return cell.lden_dB === null ? null : stepOf(cell.lden_dB, LDEN_STEPS);
  }
  textOf(cell: NightCell): string { return this.show() === 'passes' ? `${cell.passes}` : cell.lden_dB === null ? '–' : cell.lden_dB.toFixed(0); }
  labelOf(name: string, date: string, cell: NightCell | null): string {
    return `${name}, ${date}: ` + (cell ? `${cell.lden_dB === null ? 'no aircraft noise' : `Lden ${cell.lden_dB} dB`}, ${cell.passes} passes` : 'not computed');
  }

  // ── Asking ────────────────────────────────────────────────────────────────
  catchUp(): void {
    const days = this.overview()!.days;
    this.ask({ from: days[0].date, to: days[days.length - 1].date, onlyMissing: true });
  }
  recompute(): void { const c = this.chosen(); if (c) this.ask({ from: c.from, to: c.to, pointId: c.station?.id ?? null }); }
  readAgain(): void {
    const c = this.chosen();
    if (!c || c.tooLong) return;
    if (!this.sure()) { this.sure.set(true); return; }
    this.ask({ from: c.from, to: c.to, flights: true });
  }
  replay(run: NightRun): void {
    const r = run.request;
    if (r) this.ask({ from: r.from, to: r.to, flights: r.flights, pointId: r.pointId, onlyMissing: r.onlyMissing });
    else this.catchUp();
  }

  private ask(ask: NightAsk): void {
    if (this.sending() || this.busy()) return;
    this.sending.set(true); this.answer.set(null);
    this.api.askNightRun(ask).subscribe({
      next:  () => { this.sending.set(false); this.clear(); this.follow(); },
      error: e => { this.sending.set(false); this.answer.set({ bad: true, text: told(e, 'The request could not be sent.') }); },
    });
  }

  // ── Journal ───────────────────────────────────────────────────────────────
  open(run: NightRun): void {
    if (this.opened()?.id === run.id) { this.opened.set(null); return; }
    this.opened.set(run);
    this.api.getNightRun(run.id).subscribe({ next: full => { if (this.opened()?.id === run.id) this.opened.set(full); }, error: () => { /* the steps are there */ } });
  }
  titleOf(r: RunRequest | null): string {
    if (!r) return 'Nightly run';
    return `${r.onlyMissing ? 'Catch-up' : r.flights ? 'Flights read again' : 'Noise recomputed'}${r.pointId ? ` · ${r.pointId}` : ''}`;
  }
  daysOf(r: RunRequest | null): string { return !r ? 'every missing day' : r.from === r.to ? r.from : `${r.from} → ${r.to}`; }
  lengthOf(run: NightRun): string { return lasting((Date.parse(run.endUtc ?? run.seenUtc) - Date.parse(run.startUtc)) / 1000); }
  elapsed(run: NightRun): string { return lasting((this.now() - Date.parse(run.startUtc)) / 1000); }
  resultOf(run: NightRun): string {
    const of = (kind: string) => run.steps.filter(s => s.kind === kind && s.state === 'Done');
    const parts = [
      of('Flights').length && `${of('Flights').length} day(s) of flights`,
      of('Noise').length   && `${of('Noise').reduce((s, x) => s + x.count, 0)} station-day(s)`,
      of('Links').length   && `${of('Links').length} day(s) linked`,
      run.steps.filter(s => s.state === 'Skipped').length && `${run.steps.filter(s => s.state === 'Skipped').length} skipped`,
      run.steps.filter(s => s.state === 'Failed').length  && `${run.steps.filter(s => s.state === 'Failed').length} failed`,
    ].filter(Boolean);
    return parts.join(' · ') || 'nothing was missing';
  }
}

const clamp = (v: number, count: number) => Math.max(0, Math.min(count - 1, v));

/** With some air, and never flat. */
function span(values: number[], least: number): [number, number] {
  const a = Math.min(...values), b = Math.max(...values), air = Math.max(least, (b - a) * 0.08);
  return [Math.max(0, a - air), b + air];
}
function ticks(from: number, to: number): number[] {
  const rough = (to - from) / 5, unit = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map(m => m * unit).find(s => s >= rough)!;
  const all: number[] = [];
  for (let v = Math.ceil(from / step) * step; v <= to; v += step) all.push(+v.toFixed(6));
  return all;
}
const told = (e: { error?: { detail?: string } }, otherwise: string): string => e?.error?.detail ?? otherwise;

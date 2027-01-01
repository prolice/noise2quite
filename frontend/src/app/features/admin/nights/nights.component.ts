import { fromServer } from '../shared/server-texts';
import { ApiService } from '../../../core/services/api.service';
import { RouteCheckDays } from '../../../core/models/route-check.models';
import { RouteCheckDaysComponent, routeCheckBadge } from './route-check-days.component';
import { DatePipe, DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { NightAsk, NightCell, NightDay, NightOverview, NightRun, NightRuns, NoiseShare, RunRequest } from '../../../core/models/night.models';
import { AdminService } from '../../../core/services/admin.service';
import { ThemeService } from '../../../core/theme.service';
import { ReleaseListComponent } from '../../../core/releases/release-list.component';
import { SITE_VERSION } from '../../../core/releases/site-releases';
import { AirportReportComponent } from '../report/airport-report.component';
import { AGENT_RELEASES } from './agent-releases';
import { Choice, DayState, Dot, agentOf, LDEN_STEPS, PASS_STEPS, Source, barsOf, between, dayStateOf, dotsOf, fitOf, lasting, metarOf, progressOf, periodOf, sector, stepOf, toggled, strength, lackOf, SIGNS, SourceState, waits } from './night-figures';
import { locale, TextPipe, tr, figure, colon } from '../../../core/i18n/i18n';
import { AdminBarComponent } from '../shared/admin-bar.component';

const FAST = 2_000, SLOW = 30_000;
/** Measured on Azure: 510 days of a station in 11 minutes. */
const STATION_DAY_S = 1.3, FLIGHT_DAY_S = 300;
/** Same as NightConsoleService.MaxFlightDays. */
const MAX_FLIGHT_DAYS = 3;
/** Rings of the dial, from the centre. That of the tracks grows with the flights of the day. */
const RINGS: Record<Source, [number, number]> = { noise: [88, 112], weather: [116, 140], tracks: [144, 194] };
type Tab = 'overview' | Source | 'routes' | 'journal' | 'agent';
const TABS: { id: Tab; name: string }[] = [{ id: 'overview', name: tr('Overview') }, { id: 'tracks', name: tr('Tracks') }, { id: 'weather', name: tr('Weather') }, { id: 'noise', name: tr('Noise') }, { id: 'routes', name: tr('Routes') }, { id: 'journal', name: tr('Journal') }, { id: 'agent', name: tr('Agent') }];
const PLOT = { w: 520, h: 350, left: 42, right: 14, top: 14, bottom: 34 };

/** Console of the work done every night by the agent on Azure: what is there, what made the noise, and what to run again. */
/** Of a tab: what is late here comes before what is late at the source. */
const worst = (states: SourceState[]): 'ok' | 'bad' | 'wait' => states.some(s => s === 'bad' || s === 'part') ? 'bad' : states.includes('wait') ? 'wait' : 'ok';

@Component({
  selector: 'app-admin-nights',
  standalone: true,
  imports: [AdminBarComponent, RouteCheckDaysComponent, AirportReportComponent, DatePipe, DecimalPipe, ReleaseListComponent, RouterLink, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './nights.component.html',
  styleUrls: ['../_admin-shared.scss', './nights.component.scss'],
  host: { '[attr.data-look]': 'theme.theme()' },
})
export class AdminNightsComponent {
  readonly figure = figure;
  readonly colon = colon;
  private readonly api  = inject(AdminService);
  private readonly site = inject(ApiService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly router = inject(Router);
  private readonly route  = inject(ActivatedRoute);
  readonly theme  = inject(ThemeService);
  readonly canAsk = inject(AuthService).hasPermission('Feature.ManagePublicVnp');

  readonly reporting = signal(false);
  /** Days shown; 0: all those kept, this month and the last one. */
  readonly period   = signal(0);
  readonly periods  = [{ days: 7, name: tr('{0} days', 7) }, { days: 14, name: tr('{0} days', 14) }, { days: 0, name: tr('This month and the last') }];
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
  /** Days that adsb.lol has not published yet: nothing to do here. */
  readonly late = computed(() => {
    const o = this.overview(), days = o?.days.filter(waits) ?? [];
    return { days: days.length, cells: days.reduce((sum, d) => sum + o!.stations.length - d.stations, 0), first: days[0]?.date, looked: days.at(-1)?.lack?.lookedUtc ?? null };
  });
  /** What is missing on our side. */
  readonly ours = computed(() => ({ cells: this.missing() - this.late().cells, days: this.daysWithoutFlights() - this.late().days }));
  readonly signs = SIGNS;
  readonly waits = waits;
  readonly why = lackOf;
  readonly percent = computed(() => {
    const c = this.overview()?.completion ?? 0;
    // That of the least complete source, and never 100 % when something is missing.
    return Math.min(c < 1 ? Math.min(99.9, Math.floor(c * 1000) / 10) : 100, ...this.sources().map(s => s.percent));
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
    const all = [`${d.date}${colon()}${tr('{0} flights', d.flights)}`];
    if (!d.saved) all.push(lackOf(d));
    if (d.missing) all.push(d.rebuilt == null ? tr('{0} aircraft without a track: read the flights again to rebuild them', d.missing) : tr('{0} aircraft without a track, too few positions to rebuild them', d.missing));
    if (d.rebuilt) all.push(tr('{0} rebuilt', d.rebuilt));
    return all.join(' · ');
  }

  // ── Tabs ──────────────────────────────────────────────────────────────────
  readonly tab  = signal<Tab>('overview');
  /** The daily route check, shown in its own tab. */
  readonly routeDays = signal<RouteCheckDays | null>(null);
  readonly routeDaysFailed = signal(false);
  readRouteDays(): void {
    this.site.getRouteCheckDays().subscribe({ next: d => { this.routeDays.set(d); this.routeDaysFailed.set(false); }, error: () => this.routeDaysFailed.set(true) });
  }

  readonly tabs = computed(() => {
    const o = this.overview(), sources = this.sources();
    const of = (id: Tab): { state: 'ok' | 'bad' | 'wait' | 'run' | 'none'; say: string } => {
      if (id === 'journal') {
        const last = this.last();
        return this.busy() ? { state: 'run', say: tr('running') } : last ? { state: last.run.state === 'Failed' ? 'bad' : 'ok', say: last.run.state === 'Failed' ? tr('errors') : tr('last run') } : { state: 'none', say: '–' };
      }
      if (id === 'routes') return routeCheckBadge(this.routeDays());
      if (id === 'agent') { const a = this.agent(); return a.version ? { state: a.late ? 'bad' : 'ok', say: a.version } : { state: 'none', say: tr('version not known') }; }
      if (!o) return { state: 'none', say: '…' };
      if (id === 'overview') return { state: worst(this.toLook().flatMap(d => d.says.map(s => s.state))), say: `${figure(this.percent())} %` };
      const s = sources.find(x => x.id === id)!;
      return { state: worst(this.states().map(d => d.says.find(x => x.source === id)!.state)), say: s.days ? tr(s.days > 1 ? '{0} days' : '{0} day', s.days) : tr('complete') };
    };
    return TABS.map(t => ({ ...t, ...of(t.id) }));
  });
  /** In the address too: a link, a refresh or the back button finds the tab again. */
  go(tab: Tab): void {
    if (tab !== this.tab()) this.clear();
    this.tab.set(tab);
    void this.router.navigate([], { relativeTo: this.route, queryParams: tab === 'overview' ? {} : { tab } });
  }
  moveTab(event: KeyboardEvent): void {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = TABS[(TABS.findIndex(t => t.id === this.tab()) + step + TABS.length) % TABS.length].id;
    this.go(next);
    this.host.nativeElement.querySelector<HTMLElement>(`#tab-${next}`)?.focus();
  }

  // ── One day, in every tab ─────────────────────────────────────────────────
  readonly states   = computed<DayState[]>(() => { const o = this.overview(); return o ? o.days.map((d, i) => dayStateOf(d, o.stations.length, this.metars()[i])) : []; });
  readonly toLook   = computed(() => this.states().filter(d => !d.ok).reverse());
  private readonly picked = signal<string | null>(null);
  /** The day clicked, else the last one that lacks something, else the last one. */
  readonly day      = computed(() => this.states().find(d => d.date === this.picked()) ?? this.toLook()[0] ?? this.states().at(-1) ?? null);
  readonly trackDay = computed(() => { const days = this.overview()?.days ?? []; return days.find(d => d.date === this.picked()) ?? this.tracks().worst ?? days.at(-1) ?? null; });
  readonly mostFlights = computed(() => Math.max(1, ...(this.overview()?.days ?? []).map(d => d.flights + d.missing)));
  showDay(date: string): void { this.picked.set(date); }
  moveDay(event: KeyboardEvent, i: number): void {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step && event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    const days = this.states(), next = (i + step + days.length) % days.length;
    this.showDay(days[next].date);
    this.host.nativeElement.querySelector<SVGElement>(`[data-ray="${next}"]`)?.focus();
  }
  readonly sources = computed(() => {
    const states = this.states(), o = this.overview(), n = states.length || 1;
    const of = (id: Source) => states.filter(d => d.says.find(s => s.source === id)!.state !== 'ok').length;
    const flights = this.flights(), lost = this.tracks().aircraft, cells = n * (o?.stations.length || 1);
    const share = (have: number, all: number) => have < all ? Math.min(99.9, Math.floor(have / all * 1000) / 10) : 100;
    return [
      { id: 'tracks' as const,  name: tr('Tracks'),  days: of('tracks'),  percent: Math.min(share(flights, flights + lost), share(n - this.daysWithoutFlights(), n)), say: tr('{0} flights', flights.toLocaleString(locale())) },
      { id: 'weather' as const, name: tr('Weather'), days: of('weather'), percent: this.metar().percent, say: tr('{0} of {1} half hours', this.metar().whole.toLocaleString(locale()), this.metar().expected.toLocaleString(locale())) },
      { id: 'noise' as const,   name: tr('Noise'),   days: of('noise'),   percent: share(cells - this.missing(), cells), say: tr('{0} of {1} station-days', (cells - this.missing()).toLocaleString(locale()), cells.toLocaleString(locale())) },
    ];
  });
  readonly dial = computed(() => {
    const days = this.overview()?.days ?? [], states = this.states(), n = days.length, most = Math.max(1, ...days.map(d => d.flights));
    return states.map((s, i) => {
      const from = (i + 0.08) / n, to = (i + 0.92) / n, middle = (i + 0.5) / n * 2 * Math.PI;
      return {
        date: s.date, label: `${s.date}. ` + s.says.map(x => `${x.name}: ${x.say}`).join('. '), hit: sector(84, 199, i / n, (i + 1) / n),
        parts: s.says.map(x => {
          const [inner, outer] = RINGS[x.source], end = x.source === 'tracks' ? inner + 16 + (outer - inner - 16) * days[i].flights / most : outer, r = x.source === 'tracks' ? inner + 9 : (inner + outer) / 2;
          return { source: x.source, state: x.state, d: sector(inner, end, from, to), x: 200 + r * Math.sin(middle), y: 200 - r * Math.cos(middle) };
        }),
      };
    });
  });
  /** The map plays the day from this time at the airport. */
  replayOf(date: string, time = '07:00'): { mode: string; t: string; speed: number } { return { mode: 'replay', t: `${date}T${time}`, speed: 10 }; }
  choose(date: string): void { const i = this.overview()!.days.findIndex(d => d.date === date); this.answer.set(null); this.sure.set(false); this.choice.set({ stations: null, days: [i] }); }
  fix(d: DayState): void {
    this.showDay(d.date);
    if (d.fix === 'catch' || d.fix === 'look') this.ask({ from: d.date, to: d.date, onlyMissing: true });
    // The archives are saved by UTC day: missing reports may be in the one before.
    else if (d.says.some(s => s.source === 'weather' && s.state !== 'ok')) this.repairMetar(d.says.some(s => s.source === 'tracks' && s.state === 'bad'));
    else this.choose(d.date);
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

  // ── Agent ─────────────────────────────────────────────────────────────────
  readonly releaseNames = { new: tr('New|version'), better: tr('Better'), fixed: tr('Fixed') };
  readonly releases = AGENT_RELEASES.map(r => ({ ...r, title: tr(r.title), changes: r.changes.map(c => ({ ...c, text: tr(c.text) })) }));
  readonly siteVersion = SITE_VERSION;
  /** The version is that of its last run: a new one shows once it has run. */
  readonly agent = computed(() => agentOf(this.runs()?.runs ?? []));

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
    const days = o.days.filter((_, i) => !c.days || c.days.includes(i)), saved = days.filter(d => d.saved);
    const stations = o.stations.filter(s => !c.stations || c.stations.includes(s.id));
    if (!days.length || !stations.length) return null;
    const one = days.length === 1 ? days[0] : null, all = stations.length === o.stations.length, period = periodOf(days.map(d => d.date));
    return {
      from: period.from, to: period.to, whole: !period.days, days: days.length, one, dates: days.map(d => d.date),
      all, stations: stations.length, station: stations.length === 1 ? stations[0] : null, ids: all ? null : stations.map(s => s.id),
      cell: one && stations.length === 1 ? stations[0].days[o.days.indexOf(one)] : null,
      // The noise is computed from the flights: a day without them is left out.
      saved: saved.map(d => d.date), without: days.filter(d => !d.saved && !waits(d)).length, late: days.some(waits), cells: saved.length * stations.length,
      time: lasting(saved.length * stations.length * STATION_DAY_S), flightTime: lasting(days.length * FLIGHT_DAY_S), tooLong: days.length > MAX_FLIGHT_DAYS,
    };
  });

  // ── Weather ───────────────────────────────────────────────────────────────
  readonly metars = computed(() => { const o = this.overview(); return o ? o.days.map(d => ({ date: d.date, saved: d.saved, late: waits(d), ...metarOf(d, o.timezone) })) : []; });
  readonly metar  = computed(() => {
    const sum = (pick: (d: { expected: number; received: number; whole: number }) => number) => this.metars().reduce((s, d) => s + pick(d), 0);
    const expected = sum(d => d.expected), whole = sum(d => d.whole), received = sum(d => d.received);
    return { expected, received, whole, percent: whole < expected ? Math.min(99.9, Math.floor(whole / expected * 1000) / 10) : 100, days: this.metars().filter(d => d.whole < d.expected).length };
  });
  /** The day clicked, else the one that lacks the most, else the last one. */
  readonly metarDay = computed(() => {
    const all = this.metars();
    return all.find(d => d.date === this.picked()) ?? all.reduce<(typeof all)[number] | null>((worst, d) => !worst || d.whole / d.expected <= worst.whole / worst.expected ? d : worst, null);
  });
  /** The archives are saved by UTC day: the first hours of a day at the airport belong to the one before. */
  repairMetar(wholeDay = false): void {
    const o = this.overview(), day = this.metarDay();
    if (!o || !day?.gaps.length) return;
    const index = (utc: number) => clamp(o.days.findIndex(d => d.date === new Date(utc * 1000).toISOString().slice(0, 10)), o.days.length);
    this.answer.set(null); this.sure.set(false);
    const own = o.days.findIndex(d => d.date === day.date), from = index(day.gaps[0].fromUtc), to = index(day.gaps[day.gaps.length - 1].toUtc - 1);
    this.choice.set({ stations: null, days: between([...o.days.keys()], wholeDay ? Math.min(from, own) : from, wholeDay ? Math.max(to, own) : to) });
  }

  // ── What makes the noise ──────────────────────────────────────────────────
  readonly by      = signal<'types' | 'airlines' | 'kinds'>('types');
  readonly bars    = computed(() => { const o = this.overview(); return o ? barsOf(o.links[this.by()] as NoiseShare[], 9) : []; });
  readonly barMax  = computed(() => Math.max(0.01, ...this.bars().flatMap(b => [b.noise, b.traffic])));
  readonly lead    = computed(() => {
    const known = this.bars().filter(b => b.passes > 0 && !b.group);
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
    this.readRouteDays();
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe(p => this.tab.set(TABS.find(t => t.id === p.get('tab'))?.id ?? 'overview'));
    this.follow();
    this.load();
  }

  load(): void {
    const days = this.period();
    this.api.getNights(days).subscribe({
      next:  o => { if (days === this.period()) { this.overview.set(o); this.error.set(''); } },
      error: e => this.error.set(told(e, tr('The nights could not be loaded.'))),
    });
  }

  /** Two months are wider than the page: the last days first. Done once for each grid drawn. */
  private readonly latestFirst = effect(() => {
    if (!this.overview() || this.tab() === 'journal') return;
    requestAnimationFrame(() => this.host.nativeElement.querySelectorAll<HTMLElement>('.grid-wrap:not([data-shown]), .cols:not([data-shown]), .metar__days:not([data-shown])')
      .forEach(box => { box.dataset['shown'] = ''; box.scrollLeft = box.scrollWidth; }));
  });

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
      error: e => { this.runsError.set(told(e, tr('The journal of the runs could not be read.'))); again(); },
    });
  }

  private finished(run: NightRun): void {
    this.live.set(null);
    this.load();
    const bad = run.state === 'Failed';
    this.answer.set({ bad, text: bad ? tr('The run ended with errors: open it in the Journal tab.') : tr('Done in {0}. The figures are up to date.', this.lengthOf(run)) });
  }

  // ── Choosing ──────────────────────────────────────────────────────────────
  /** Where Shift + click starts from. */
  private anchor: { day?: number; station?: string } = {};
  private select(choice: Choice | null): void { this.answer.set(null); this.sure.set(false); this.choice.set(choice && (choice.days || choice.stations) ? choice : null); }
  private allDays(): number[] { return [...this.overview()!.days.keys()]; }
  private allStations(): string[] { return this.stations().map(s => s.id); }

  /** The head of a column: this day is added, or taken away. */
  pickDay(day: number, event?: MouseEvent): void {
    const c = this.choice(), days = event?.shiftKey && this.anchor.day !== undefined ? between(this.allDays(), this.anchor.day, day) : [day];
    this.anchor.day = day;
    this.select({ stations: c?.stations ?? null, days: event?.shiftKey ? [...new Set([...c?.days ?? [], ...days])] : toggled(c?.days ?? null, days) });
  }
  /** The head of a row: this station is added, or taken away. */
  pickStation(station: string, event?: MouseEvent): void {
    const c = this.choice(), ids = event?.shiftKey && this.anchor.station ? between(this.allStations(), this.anchor.station, station) : [station];
    this.anchor.station = station;
    this.select({ days: c?.days ?? null, stations: event?.shiftKey ? [...new Set([...c?.stations ?? [], ...ids])] : toggled(c?.stations ?? null, ids) });
  }
  /** One cell alone, or with Shift the rectangle up to it. */
  pick(day: number, station: string, event?: MouseEvent): void {
    if (this.dragged) { this.dragged = false; return; }
    const c = this.choice();
    if (event?.shiftKey && this.anchor.day !== undefined && this.anchor.station) { this.rectangle(day, station); return; }
    this.anchor = { day, station };
    this.select(c?.days?.length === 1 && c.stations?.length === 1 && this.isChosen(day, station) ? null : { days: [day], stations: [station] });
  }
  private rectangle(day: number, station: string): void {
    this.select({ days: between(this.allDays(), this.anchor.day!, day), stations: between(this.allStations(), this.anchor.station!, station) });
  }
  /** The mouse pressed on a cell and moved over others draws the rectangle. */
  private from: { day: number; station: string } | null = null;
  private dragged = false;
  press(day: number, station: string, event: PointerEvent): void { this.dragged = false; this.from = event.pointerType === 'mouse' && event.button === 0 && !event.shiftKey ? { day, station } : null; }
  over(day: number, station: string, event: PointerEvent): void {
    if (!this.from || !(event.buttons & 1)) return;
    if (!this.dragged && this.from.day === day && this.from.station === station) return;
    this.dragged = true; this.anchor = { ...this.from };
    this.rectangle(day, station);
  }
  /** Released on another cell than the first, the browser sends no click to a cell. */
  released(): void { this.from = null; if (this.dragged) setTimeout(() => this.dragged = false); }

  readonly isAll = computed(() => { const c = this.chosen(); return !!c && c.days === this.overview()!.days.length && c.stations >= this.stations().length; });
  /** Every cell shown; the days and stations can then be taken away one by one. */
  pickAll(): void { this.select(this.isAll() ? null : { days: this.allDays(), stations: this.allStations() }); }
  clear(): void { this.choice.set(null); this.sure.set(false); }
  isChosen(day: number | null, station: string | null): boolean {
    const c = this.choice();
    return !!c && (day === null || !c.days || c.days.includes(day)) && (station === null || !c.stations || c.stations.includes(station));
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
  labelOf(name: string, day: NightDay, cell: NightCell | null): string {
    return `${name}, ${day.date}${colon()}` + (cell ? `${cell.lden_dB === null ? tr('no aircraft noise') : tr('Lden {0} dB', cell.lden_dB)}, ${tr('{0} passes', cell.passes)}` : waits(day) ? tr('not published yet by adsb.lol') : tr('not computed'));
  }

  // ── Asking ────────────────────────────────────────────────────────────────
  catchUp(): void {
    const days = this.overview()!.days;
    this.ask({ from: days[0].date, to: days[days.length - 1].date, onlyMissing: true });
  }
  recompute(): void { const c = this.chosen(); if (c?.saved.length) this.ask({ ...periodOf(c.saved), pointIds: c.ids }); }
  readAgain(): void {
    const c = this.chosen();
    if (!c || c.tooLong) return;
    if (!this.sure()) { this.sure.set(true); return; }
    this.ask({ ...periodOf(c.dates), flights: true });
  }
  replay(run: NightRun): void {
    const r = run.request;
    if (r) this.ask({ from: r.from, to: r.to, flights: r.flights, onlyMissing: r.onlyMissing, pointIds: r.pointIds ?? (r.pointId ? [r.pointId] : null), ...(r.days ? { days: r.days } : {}) });
    else this.catchUp();
  }

  private ask(ask: NightAsk): void {
    if (this.sending() || this.busy()) return;
    this.sending.set(true); this.answer.set(null);
    this.api.askNightRun(ask).subscribe({
      next:  () => { this.sending.set(false); this.clear(); this.follow(); },
      error: e => { this.sending.set(false); this.answer.set({ bad: true, text: told(e, tr('The request could not be sent.')) }); },
    });
  }

  // ── Journal ───────────────────────────────────────────────────────────────
  open(run: NightRun): void {
    if (this.opened()?.id === run.id) { this.opened.set(null); return; }
    this.opened.set(run);
    this.api.getNightRun(run.id).subscribe({ next: full => { if (this.opened()?.id === run.id) this.opened.set(full); }, error: () => { /* the steps are there */ } });
  }
  readonly said = fromServer;
  readonly kinds: Record<string, string> = { Flights: tr('Flights'), Noise: tr('Noise'), Links: tr('Links') };
  /** "Flights 2026-12-20", as the agent writes it. */
  stepName(step: string): string { const [kind, ...day] = step.split(' '); return [this.kinds[kind] ?? kind, ...day].join(' '); }
  titleOf(r: RunRequest | null): string {
    if (!r) return tr('Nightly run');
    return `${r.airport ? `${r.airport} · ` : ''}${r.onlyMissing ? tr('Catch-up') : r.flights ? tr('Flights read again') : tr('Noise recomputed')}${r.pointId ? ` · ${r.pointId}` : r.pointIds ? ` · ${tr('{0} stations', r.pointIds.length)}` : ''}`;
  }
  daysOf(r: RunRequest | null): string { return !r ? tr('every missing day') : r.from === r.to ? r.from : `${r.from} → ${r.to}${r.days ? ` (${tr('{0} days', r.days.length)})` : ''}`; }
  lengthOf(run: NightRun): string { return lasting((Date.parse(run.endUtc ?? run.seenUtc) - Date.parse(run.startUtc)) / 1000); }
  elapsed(run: NightRun): string { return lasting((this.now() - Date.parse(run.startUtc)) / 1000); }
  resultOf(run: NightRun): string {
    const of = (kind: string) => run.steps.filter(s => s.kind === kind && s.state === 'Done');
    const parts = [
      of('Flights').length && tr('{0} day(s) of flights', of('Flights').length),
      of('Noise').length   && tr('{0} station-day(s)', of('Noise').reduce((s, x) => s + x.count, 0)),
      of('Links').length   && tr('{0} day(s) linked', of('Links').length),
      run.steps.filter(s => s.state === 'Skipped').length && tr('{0} skipped', run.steps.filter(s => s.state === 'Skipped').length),
      run.steps.filter(s => s.state === 'Failed').length  && tr('{0} failed', run.steps.filter(s => s.state === 'Failed').length),
    ].filter(Boolean);
    return parts.join(' · ') || tr('nothing was missing');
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
const told = (e: { error?: { detail?: string } }, otherwise: string): string => fromServer(e?.error?.detail) ?? otherwise;

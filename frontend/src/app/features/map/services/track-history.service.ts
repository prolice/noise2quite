import { tr } from '../../../core/i18n/i18n';
import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { Subscription } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { waitForServer } from '../../../core/services/server-wait';
import { HistoryDays, HistoryGap, HistoryTrack, PassageKind } from '../../../core/models/history.models';
import { MetarObservation } from '../../../core/models/metar.models';
import { airportUtc, dayLabel } from './airport-time';
import { smoothTrack } from './smooth-track';
import { TrackSelectionService, matches } from './track-selection.service';
import { RouteCheckFlight, RouteVerdict, RouteCorridor } from '../../../core/models/route-check.models';
import { RouteAccessService } from '../../../core/services/route-access.service';
import { deviationPoints } from './deviation-points';
import { returnPoints } from './land-return';

export const PASSAGES: Record<PassageKind, { label: string; plural: string; colour: string; sign: string }> = {
  Arrival:    { label: tr('Arrival'),      plural: tr('Arrivals'),      colour: '#c2410c', sign: '↘' },
  Departure:  { label: tr('Departure'),    plural: tr('Departures'),    colour: '#1d4ed8', sign: '↗' },
  Overflight: { label: tr('Overflight'),   plural: tr('Overflights'),   colour: '#4b5563', sign: '→' },
  Local:      { label: tr('Local flight'), plural: tr('Local flights'), colour: '#a21caf', sign: '↻' },
};
export const PASSAGE_KINDS = Object.keys(PASSAGES) as PassageKind[];

/** How a flight followed its route. A verdict is never shown by its colour alone: its sign goes with it. */
export const ROUTE_VERDICTS: Record<RouteVerdict, { label: string; colour: string; sign: string }> = {
  Followed:      { label: tr('Route followed'),  colour: '#1d6fd0', sign: '✓' },
  Deviated:      { label: tr('Deviation'),       colour: '#e8590c', sign: '▲' },
  NotAssessable: { label: tr('Not assessable'),  colour: '#64748b', sign: '◌' },
  NoRoute:       { label: tr('No route flown'),  colour: '#94a3b8', sign: '∅' },
};
export const ROUTE_VERDICT_KINDS = Object.keys(ROUTE_VERDICTS) as RouteVerdict[];
/** A flight that is compared with no route: an overflight, a local flight. */
export const NO_VERDICT_COLOUR = '#cbd5e1';
export type TrackColour = 'kind' | 'altitude' | 'verdict';

export interface HistoryPeriod { date: string; from: string; to: string; }
export const WHOLE_DAY = { from: '00:00', to: '23:59' };

/** The past flights shown on the map: period, filters and selected flight. */
@Injectable({ providedIn: 'root' })
export class TrackHistoryService {
  private readonly api = inject(ApiService);
  private readonly selection = inject(TrackSelectionService);
  readonly access = inject(RouteAccessService);
  private request?: Subscription;
  private checkRequest?: Subscription;

  readonly days     = signal<HistoryDays | null>(null);
  readonly period   = signal<HistoryPeriod | null>(null);
  /** As received. */
  readonly tracks   = signal<HistoryTrack[]>([]);
  /** What the map shows: smoothed lines, or the positions as received. The noise always uses the second ones. */
  readonly smooth   = signal(true);
  private readonly smoothed = computed(() => this.tracks().map(smoothTrack));
  readonly flights  = computed(() => this.smooth() ? this.smoothed() : this.tracks());
  readonly gaps     = signal<HistoryGap[]>([]);
  /** The loaded period in Unix seconds. Set last: the flights are there. */
  readonly range    = signal<{ from: number; to: number } | null>(null);
  readonly weather  = signal<MetarObservation[]>([]);
  /** Moment whose weather is shown when no clock runs (Unix seconds): the last one replayed or selected. */
  readonly weatherAt = signal(0);
  readonly loading  = signal(false);
  /** The server starts: the flights are asked again until it answers. */
  readonly waiting  = signal(false);
  readonly progress = computed(() => this.waiting() ? tr('The server is starting. The flights will show up by themselves…') : tr('Loading flights…'));
  readonly error    = signal<string | null>(null);

  readonly kinds    = signal<ReadonlySet<PassageKind>>(new Set(PASSAGE_KINDS));
  readonly query    = signal('');
  readonly colourBy = signal<TrackColour>('kind');

  /** How each departure and arrival followed its route, by flight. Empty without the proof by charts. */
  readonly checks = signal<ReadonlyMap<string, RouteCheckFlight>>(new Map());
  /** Verdicts kept. All of them: this filter is off, and the flights compared with no route stay shown. */
  readonly verdicts = signal<ReadonlySet<RouteVerdict>>(new Set(ROUTE_VERDICT_KINDS));
  /** Detected routes kept. Empty: all of them. */
  readonly routes = signal<ReadonlySet<string>>(new Set());
  /** The routes detected in this period, the most flown first. */
  readonly routeCounts = computed(() => {
    const count = new Map<string, number>();
    for (const c of this.checks().values()) if (c.assignment) count.set(c.assignment.route, (count.get(c.assignment.route) ?? 0) + 1);
    return [...count].map(([route, flights]) => ({ route, flights })).sort((a, b) => b.flights - a.flights || a.route.localeCompare(b.route));
  });
  readonly verdictCounts = computed(() => {
    const count: Record<RouteVerdict, number> = { Followed: 0, Deviated: 0, NotAssessable: 0, NoRoute: 0 };
    for (const c of this.checks().values()) count[c.verdict]++;
    return count;
  });
  /** Where the flights shown went out of their corridor. */
  /** The corridors as they are drawn, given by the map: a crossing is put where the line of its flight cuts them. */
  readonly corridors = signal<readonly RouteCorridor[]>([]);
  readonly deviations = computed(() => deviationPoints(this.shown(), this.checks(), route => this.corridors().find(c => c.id === route)));
  /** Least altitude of the return over land (ft). Null: this airport has no such rule, or the account may not see the checks. */
  readonly landReturnFt = signal<number | null>(null);
  /** Only the flights that came back over land too low. */
  readonly lowReturns = signal(false);
  readonly lowReturnCount = computed(() => [...this.checks().values()].filter(c => c.landReturn?.status === 'Below').length);
  /** Where the flights shown came back over land. */
  readonly returns = computed(() => this.landReturnFt() === null ? [] : returnPoints(this.shown(), this.checks()));
  /** A filter on the route flown is set. */
  readonly byRoute = computed(() => this.checks().size > 0 && (this.verdicts().size < ROUTE_VERDICT_KINDS.length || this.routes().size > 0));
  readonly selectedId = signal<string | null>(null);

  readonly label    = computed(() => {
    const p = this.period();
    if (!p) return tr('Choose a day');
    const whole = p.from === WHOLE_DAY.from && p.to === WHOLE_DAY.to;
    return dayLabel(p.date) + (whole ? '' : ` · ${p.from}–${p.to}`);
  });
  /** Aircraft that the source lacks on this day. A few are usual. */
  readonly missing = computed(() => {
    const missing = this.days()?.days.find(d => d.date === this.period()?.date)?.missing ?? 0;
    return missing > 5 ? missing : 0;
  });
  readonly timezone = computed(() => this.days()?.timezone ?? 'UTC');
  readonly shown    = computed(() => {
    if (this.selection.onlyKept()) return this.flights().filter(t => this.selection.kept().has(t.id));
    const criteria = this.selection.criteria(), zones = this.selection.zones(), asked = this.selection.active() > 0;
    const query = this.query().trim().toLowerCase();
    const checks = this.checks(), byRoute = this.byRoute(), verdicts = this.verdicts(), routes = this.routes(), low = this.lowReturns();
    return this.flights().filter(t => this.kinds().has(t.kind)
      && (!byRoute || keptByRoute(checks.get(t.id), verdicts, routes))
      && (!low || checks.get(t.id)?.landReturn?.status === 'Below')
      && (!query || [t.callsign, t.registration, t.aircraftType, t.icao24].some(v => v?.toLowerCase().includes(query)))
      && (!asked || matches(t, criteria, zones, this.timezone())));
  });
  /** Never a flight that the filters hide. */
  readonly selected = computed(() => this.shown().find(t => t.id === this.selectedId()) ?? null);

  /** Reads the days, then shows this one, or the last recorded one. Keeps what is already there. */
  open(date?: string | null): void {
    if (this.range() && (!date || this.period()?.date === date)) { this.error.set(null); return; }
    this.stop();
    this.loading.set(true);
    this.error.set(null);
    this.request = this.api.getHistoryDays().pipe(waitForServer(() => this.waiting.set(true))).subscribe({
      next: days => {
        this.waiting.set(false);
        this.days.set(days);
        const recorded = days.days.filter(d => d.recorded > 0.1);   // the first hour of yesterday comes with the day before
        const day = recorded.find(d => d.date === date) ?? recorded[0];
        if (day) {
          this.load({ date: day.date, ...WHOLE_DAY });
          // A link to another day must not show this one without a word.
          if (date && day.date !== date)
            this.error.set(tr(days.daysBack < days.memberDays && !days.days.some(d => d.date === date) ? 'Sign in to see {0}. This is {1}.' : 'There is no data for {0}. This is {1}.', dayLabel(date), dayLabel(day.date)));
        } else {
          this.loading.set(false);
          this.error.set(tr('Yesterday\'s flights are not there yet. They usually arrive at about 05:30.'));
        }
      },
      error: err => this.fail(err),
    });
  }

  load(period: HistoryPeriod): void {
    const from = airportUtc(period.date, period.from, this.timezone());
    const to   = airportUtc(period.date, period.to, this.timezone()) + 60;   // the last minute is included
    if (!(to > from)) {
      this.error.set(tr('The end must come after the start.'));
      return;
    }
    this.request?.unsubscribe();
    this.loading.set(true);
    this.waiting.set(false);
    this.error.set(null);
    this.request = this.api.getHistoryTracks(from, to).pipe(waitForServer(() => this.waiting.set(true))).subscribe({
      next: answer => {
        this.waiting.set(false);
        this.selectedId.set(null);
        this.selection.newFlights();
        this.period.set(period);
        this.gaps.set(answer.gaps);
        this.tracks.set(answer.tracks);
        this.weather.set(answer.weather ?? []);
        if (!(this.weatherAt() >= from && this.weatherAt() < to)) this.weatherAt.set((from + to) / 2);
        this.range.set({ from, to });
        this.loading.set(false);
        this.readChecks(from, to);
      },
      error: err => this.fail(err),
    });
  }

  /** For the accounts that handed in the official charts: the flights can then be picked by route and by verdict. */
  private readChecks(from: number, to: number): void {
    this.checkRequest?.unsubscribe();
    this.checks.set(new Map());
    this.routes.set(new Set());
    this.forgetReturns();
    if (!this.access.granted()) { if (this.colourBy() === 'verdict') this.colourBy.set('kind'); return; }
    this.checkRequest = this.api.getRouteChecks(from, to).subscribe({
      next: answer => {
        if (this.range()?.from !== from) return;
        this.checks.set(new Map(answer.flights.map(f => [f.id, f])));
        this.landReturnFt.set(answer.landReturnFt ?? null);
      },
      error: () => undefined,   // the flights stay shown without this
    });
  }

  /** The filter goes with what it is about: otherwise it would hide every flight of the next day. */
  private forgetReturns(): void { this.landReturnFt.set(null); this.lowReturns.set(false); }

  toggleVerdict(verdict: RouteVerdict): void {
    const verdicts = new Set(this.verdicts());
    if (!verdicts.delete(verdict)) verdicts.add(verdict);
    this.verdicts.set(verdicts);
  }
  toggleRoute(route: string): void {
    const routes = new Set(this.routes());
    if (!routes.delete(route)) routes.add(route);
    this.routes.set(routes);
  }
  clearRouteFilters(): void { this.verdicts.set(new Set(ROUTE_VERDICT_KINDS)); this.routes.set(new Set()); }
  /** The colour of a flight when they are coloured by verdict. */
  verdictColour(id: string): string { const c = this.checks().get(id); return c ? ROUTE_VERDICTS[c.verdict].colour : NO_VERDICT_COLOUR; }

  toggleKind(kind: PassageKind): void {
    const kinds = new Set(this.kinds());
    if (!kinds.delete(kind)) kinds.add(kind);
    this.kinds.set(kinds);
  }

  /** Forgets the flights: they take several MB. */
  stop(): void {
    this.request?.unsubscribe();
    this.checkRequest?.unsubscribe();
    this.checks.set(new Map());
    this.forgetReturns();
    this.loading.set(false);
    this.waiting.set(false);
    this.error.set(null);
    this.selectedId.set(null);
    this.period.set(null);
    this.range.set(null);
    this.tracks.set([]);
    this.gaps.set([]);
    this.weather.set([]);
  }

  /** The last weather report at this moment, else the first one after it: the one used for the noise. */
  reportAt(utc: number): MetarObservation | null {
    const reports = this.weather();
    return reports.filter(r => Date.parse(r.observedAtUtc) / 1000 <= utc).at(-1) ?? reports[0] ?? null;
  }

  /** The weather report before or after the one shown. Null at the ends of the period. */
  reportBeside(direction: -1 | 1): MetarObservation | null {
    const shown = this.reportAt(this.weatherAt());
    return shown ? this.weather()[this.weather().indexOf(shown) + direction] ?? null : null;
  }

  stepWeather(direction: -1 | 1): void {
    const report = this.reportBeside(direction);
    if (report) this.weatherAt.set(Date.parse(report.observedAtUtc) / 1000);
  }

  private fail(err: unknown): void {
    this.loading.set(false);
    this.waiting.set(false);
    const status = err instanceof HttpErrorResponse ? err.status : 0;
    this.error.set(
      status === 401 ? tr('Sign in to see older days.')
      : status === 403 ? tr('This day is too old.')
      : status === 429 ? tr('Too many requests. Try again in a minute.')
      : status === 503 ? tr('Past flights are not available on this server.')
      : tr('The flights could not be loaded.'));
  }
}

/**
 * Does a flight pass the filters on the route flown? One that is compared with no route (an overflight) does not:
 * asking for the flights of a route, or for the deviations, is asking for departures and arrivals.
 * A route also keeps the flights on the routes that cannot be told from it.
 */
export function keptByRoute(check: RouteCheckFlight | undefined, verdicts: ReadonlySet<RouteVerdict>, routes: ReadonlySet<string>): boolean {
  if (!check || !verdicts.has(check.verdict)) return false;
  if (!routes.size) return true;
  const a = check.assignment;
  return !!a && (routes.has(a.route) || a.same.some(r => routes.has(r)));
}

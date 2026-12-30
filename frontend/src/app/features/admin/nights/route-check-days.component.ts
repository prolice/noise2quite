import { fromServer } from '../shared/server-texts';
import { DatePipe, DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { RouteCheckDayState, RouteCheckDays } from '../../../core/models/route-check.models';
import { ApiService } from '../../../core/services/api.service';
import { locale, TextPipe, tr, colon } from '../../../core/i18n/i18n';

/** What the tab of the page says of the daily route check. */
export function routeCheckBadge(d: RouteCheckDays | null): { state: 'ok' | 'bad' | 'run' | 'none'; say: string } {
  if (!d) return { state: 'none', say: '…' };
  if (!d.routesLoaded) return { state: 'none', say: tr('no route loaded') };
  if (d.running) return { state: 'run', say: tr('judging') };
  const late = d.days.filter(x => x.saved && !x.stored).length;
  if (d.lastError) return { state: 'bad', say: tr('error') };
  return late ? { state: 'bad', say: tr(late > 1 ? '{0} days to judge' : '{0} day to judge', late) } : { state: 'ok', say: tr('up to date') };
}

const PARTS = [
  { key: 'followed',      name: tr('Route followed'), sign: '✓' },
  { key: 'deviated',      name: tr('Deviation'),      sign: '▲' },
  { key: 'notAssessable', name: tr('Not assessable'), sign: '◌' },
  { key: 'noRoute',       name: tr('No route flown'), sign: '∅' },
] as const;

/**
 * The daily route check, in the console of the night runs: every past day, whether its departures and arrivals are
 * judged and kept, with which rules, and what was found. An administrator can have days judged again.
 */
@Component({
  selector: 'app-route-check-days',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, DecimalPipe, RouterLink, TextPipe],
  template: `
    @if (data(); as d) {
      <section class="card">
        <header class="head">
          <div>
            <h2>{{ 'Daily route check' | t }}</h2>
            <p class="lead" [attr.data-state]="status().state">{{ status().sign }} {{ status().text }}</p>
          </div>
          <div class="do">
            @if (toJudge().length) { <button type="button" class="b b--main" [disabled]="busy() || !d.routesLoaded" (click)="compute(toJudge())">{{ 'Judge the {0} missing day(s)' | t:(toJudge().length) }}</button> }
            @if (older().length) { <button type="button" class="b" [disabled]="busy()" (click)="compute(older())" [title]="'These days were judged with other routes or another corridor than today\\'s' | t">↻ {{ 'Judge again the {0} day(s) kept with older rules' | t:(older().length) }}</button> }
            <button type="button" class="b" [disabled]="busy()" (click)="again.emit()">{{ 'Refresh' | t }}</button>
          </div>
        </header>
        @if (message(); as m) { <p class="note" role="status">{{ m }}</p> }

        <dl class="facts">
          <div><dt>{{ 'Days judged' | t }}</dt><dd>{{ storedDays().length }}<small> {{ 'of {0} saved' | t:(savedDays().length) }}</small></dd></div>
          <div><dt>{{ 'Flights judged' | t }}</dt><dd>{{ total().flights | number }}</dd></div>
          <div><dt>{{ 'Deviations' | t }}</dt><dd>{{ total().deviated | number }}<small> · {{ '{0} % of those judged' | t:(total().share | number:'1.1-1') }}</small></dd></div>
          <div><dt>{{ 'Routes loaded' | t }}</dt><dd>{{ d.departureRoutes }}<small> {{ 'departures' | t }}</small> · {{ d.approachRoutes }}<small> {{ 'approaches' | t }}</small></dd></div>
          <div><dt>{{ 'Rules of today' | t }}</dt><dd class="mono">{{ d.fingerprint ?? '–' }}</dd></div>
        </dl>

        <div class="plot-wrap">
          <ol class="cols" [style.--n]="days().length" [attr.aria-label]="'Flights judged, day by day' | t">
            @for (x of days(); track x.date; let i = $index) {
              <li><button type="button" class="col" [attr.aria-pressed]="x.date === day()?.date" [title]="say(x)" (click)="chosen.set(x.date)">
                <span class="sr">{{ say(x) }}</span>
                <span class="plot" aria-hidden="true">
                  <small>{{ x.stored ? (x.deviated || '') : '' }}</small>
                  @if (x.stored) {
                    @for (p of parts; track p.key) { @if (x[p.key]) { <i class="k k--{{ p.key }}" [style.height.%]="x[p.key]! / most() * 84" [style.animation-delay.ms]="i * 16"></i> } }
                  }
                </span>
                <span class="state" aria-hidden="true" [class.state--wait]="!x.stored" [class.state--old]="x.stored && !x.current">{{ x.stored ? (x.current ? '✓' : '↻') : x.saved ? '!' : '–' }}</span>
                <span class="when" aria-hidden="true">{{ x.date | date:'EEEEE' }}<br />{{ x.date | date:'d' }}</span></button></li>
            }
          </ol>
        </div>
        <ul class="legend">
          @for (p of parts; track p.key) { <li><i class="k k--{{ p.key }}"></i>{{ p.sign }} {{ p.name }}</li> }
          <li><b class="state">✓</b>{{ 'judged with today\\'s rules' | t }}</li><li><b class="state state--old">↻</b>{{ 'judged with older rules' | t }}</li>
          <li><b class="state state--wait">!</b>{{ 'flights saved, not judged yet' | t }}</li><li><b class="state state--wait">–</b>{{ 'flights not saved' | t }}</li>
        </ul>
        <p class="hint">{{ 'The figure above a column is its number of deviations (▲). Click a day to see it.' | t }}</p>

        @if (day(); as x) {
          <div class="detail">
            <h3>{{ x.date | date:'EEEE d MMMM' }}</h3>
            @if (x.stored) {
              <dl>
                <div><dt>✓ {{ 'Followed' | t }}</dt><dd>{{ x.followed }}</dd></div><div><dt>▲ {{ 'Deviations' | t }}</dt><dd>{{ x.deviated }}</dd></div>
                <div><dt>{{ '◌ Not assessable' | t }}</dt><dd>{{ x.notAssessable }}</dd></div><div><dt>{{ '∅ No route flown' | t }}</dt><dd>{{ x.noRoute }}</dd></div>
                <div><dt>{{ 'Not compared' | t }}</dt><dd>{{ x.overflights }}<small> {{ 'overflights' | t }}</small> · {{ x.local }}<small> {{ 'local' | t }}</small>@if (x.light != null) { · {{ x.light }}<small> {{ 'under 10 t' | t }}</small> }</dd></div>
                <div><dt>{{ 'Judged' | t }}</dt><dd>{{ x.computedAtUtc! * 1000 | date:'d MMM HH:mm' }}<small> {{ 'by {0}, in {1} s' | t:x.by:(x.millis! / 1000 | number:'1.1-1') }}</small></dd></div>
              </dl>
              @if (!x.current) { <p>↻ {{ 'Judged with other routes or another corridor than today\\'s. It stays as it was judged until it is judged again.' | t }}</p> }
            } @else {
              <p>{{ x.saved ? (d.routesLoaded ? ('Its flights are saved: it is judged at the next look, within {0} minutes.' | t:d.everyMinutes) : ('Its flights are saved, but no route is loaded for this airport.' | t)) : ('Its flights are not saved yet: see the Tracks tab.' | t) }}</p>
            }
            <div class="do">
              @if (x.saved && d.routesLoaded) { <button type="button" class="b b--main" [disabled]="busy()" (click)="compute([x])">{{ x.stored ? ('↻ Judge this day again' | t) : ('Judge this day now' | t) }}</button> }
              @if (x.stored) { <a class="b" routerLink="/admin/route-check" [queryParams]="{ day: x.date }">{{ 'Its analysis in Route check' | t }}</a> }
              <a class="b" routerLink="/map" [queryParams]="{ mode: 'tracks', day: x.date }">{{ 'Its tracks on the map' | t }}</a>
            </div>
          </div>
        }

        <details class="table"><summary>{{ 'The same as a table' | t }}</summary>
          <div class="scroll"><table>
            <thead><tr><th>{{ 'Day' | t }}</th><th>{{ 'State' | t }}</th><th class="num">{{ 'Followed' | t }}</th><th class="num">{{ 'Deviations' | t }}</th><th class="num">{{ 'Not assessable' | t }}</th><th class="num">{{ 'No route' | t }}</th><th>{{ 'Judged' | t }}</th><th>{{ 'By' | t }}</th></tr></thead>
            <tbody>@for (x of d.days; track x.date) {
              <tr><td>{{ x.date }}</td><td>{{ x.stored ? (x.current ? ('✓ judged' | t) : ('↻ older rules' | t)) : x.saved ? ('! to judge' | t) : ('– not saved' | t) }}</td>
                <td class="num">{{ x.followed ?? '' }}</td><td class="num">{{ x.deviated ?? '' }}</td><td class="num">{{ x.notAssessable ?? '' }}</td><td class="num">{{ x.noRoute ?? '' }}</td>
                <td>{{ x.computedAtUtc ? (x.computedAtUtc * 1000 | date:'d MMM HH:mm') : '' }}</td><td>{{ x.by ?? '' }}</td></tr>
            }</tbody>
          </table></div>
        </details>
      </section>

      <section class="card how">
        <h2>{{ 'How it works' | t }}</h2>
        <ol>
          <li><b>{{ 'Every {0} minutes' | t:d.everyMinutes }}</b><p>{{ 'The site looks for past days whose flights are saved by the night agent and that are not judged yet.' | t }}</p></li>
          <li><b>{{ 'Each departure and arrival' | t }}</b><p>{{ 'is given its nearest published route, then judged position by position against the corridor of that route.' | t }}</p></li>
          <li><b>{{ 'The verdicts are kept' | t }}</b><p>{{ 'for {0} days. The map and the aircraft window read them: a day, once judged, stays as it was judged.' | t:d.keepDays }}</p></li>
          <li><b>{{ 'New routes, another corridor' | t }}</b><p>{{ 'do not rewrite the past. The days concerned are marked ↻ here, and are judged again only when asked.' | t }}</p></li>
        </ol>
        <p class="hint">{{ 'It runs on the site and not in the agent: the published routes are loaded here only.' | t }}</p>
      </section>
    } @else if (failed()) {
      <section class="card"><p class="lead" data-state="bad">⚠ {{ 'The daily route check could not be read.' | t }}</p></section>
    } @else {
      <section class="card"><p class="lead">{{ 'Reading…' | t }}</p></section>
    }
  `,
  styles: [`
    :host { display: grid; gap: 1rem; --followed: #257de0; --deviated: #e8590c; --na: #7b8aa3; --nr: #b6c2d4; }
    h2, h3, p, ol, ul, dl, dd { margin: 0; padding: 0; } ol, ul { list-style: none; }
    h2 { font-size: 1rem; font-weight: 700; } h3 { font-size: .95rem; }
    .card { padding: 1.1rem 1.2rem; border: 1px solid var(--line); border-radius: 14px; background: var(--card); color: var(--ink); display: grid; gap: .9rem; min-width: 0; }
    .card > * { min-width: 0; }
    .head { display: flex; flex-wrap: wrap; gap: .8rem 1.5rem; justify-content: space-between; align-items: flex-start; }
    .lead { margin-top: .25rem; color: var(--soft); font-size: .85rem; }
    .lead[data-state='ok'] { color: var(--good); } .lead[data-state='bad'] { color: var(--bad); } .lead[data-state='run'] { color: var(--noise); }
    .do { display: flex; flex-wrap: wrap; gap: .45rem; }
    .b { padding: .5rem .85rem; border: 1px solid var(--line); border-radius: 8px; background: var(--card); color: var(--ink); font: inherit; font-size: .8rem; font-weight: 600; cursor: pointer; text-decoration: none; white-space: nowrap; }
    .b:hover:not(:disabled) { background: var(--raised); } .b:disabled { opacity: .45; cursor: not-allowed; }
    .b--main { background: #1b64be; border-color: #1b64be; color: #fff; } .b--main:hover:not(:disabled) { background: #0e3d7e; }
    :is(button, a, summary):focus-visible { outline: 2px solid var(--noise); outline-offset: 2px; }
    .note { padding: .55rem .8rem; border-radius: 8px; background: var(--raised); font-size: .82rem; }
    .facts, .detail dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: .6rem; }
    .facts div, .detail dl div { padding: .6rem .75rem; border-radius: 10px; background: var(--raised); }
    dt { color: var(--soft); font-size: .7rem; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; }
    dd { margin-top: .15rem; font-size: 1.15rem; font-weight: 700; font-variant-numeric: tabular-nums; } dd small { color: var(--soft); font-size: .72rem; font-weight: 500; }
    .mono { font-family: ui-monospace, monospace; font-size: .9rem; }
    .plot-wrap { overflow-x: auto; }
    .cols { display: grid; grid-template-columns: repeat(var(--n), minmax(26px, 1fr)); gap: 3px; padding: 3px; }
    .col { position: relative; width: 100%; padding: 4px 2px; border: 0; border-radius: 8px; background: none; color: var(--ink); font: inherit; font-size: .66rem; text-align: center; cursor: pointer; }
    .col:hover { background: var(--raised); } .col[aria-pressed='true'] { background: var(--raised); box-shadow: inset 0 0 0 2px var(--noise); }
    .plot { display: flex; flex-direction: column; justify-content: flex-end; gap: 2px; height: 180px; }
    .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .plot small { color: var(--ink); font-weight: 800; font-variant-numeric: tabular-nums; min-height: 1em; }
    .plot i { display: block; min-height: 3px; border-radius: 3px; transform-origin: bottom; animation: grow .5s cubic-bezier(.2, .8, .2, 1) backwards; }
    @keyframes grow { from { transform: scaleY(0); } }
    .k { display: inline-block; } .k--followed { background: var(--followed); } .k--deviated { background: var(--deviated); } .k--notAssessable { background: var(--na); } .k--noRoute { background: var(--nr); }
    .state { display: block; margin: 5px 0 3px; border-radius: 5px; line-height: 20px; font-weight: 800; color: var(--good); }
    .state--old { color: var(--noise); }
    .state--wait { background: var(--warn-bg) repeating-linear-gradient(45deg, transparent 0 4px, rgba(251, 179, 21, .35) 4px 6px); color: var(--warn); }
    .when { display: block; line-height: 1.25; color: var(--soft); }
    .legend { display: flex; flex-wrap: wrap; gap: .4rem 1.1rem; color: var(--soft); font-size: .76rem; }
    .legend li { display: flex; align-items: center; gap: .35rem; } .legend i { width: 12px; height: 12px; border-radius: 3px; } .legend .state { display: inline-block; width: 20px; margin: 0; text-align: center; }
    .hint { color: var(--soft); font-size: .76rem; }
    .detail { padding: .9rem 1rem; border: 1px solid var(--line); border-radius: 12px; display: grid; gap: .7rem; } .detail p { font-size: .84rem; }
    .table summary { cursor: pointer; color: var(--soft); font-size: .8rem; font-weight: 600; }
    .scroll { overflow-x: auto; margin-top: .5rem; }
    table { width: 100%; border-collapse: collapse; font-size: .8rem; } th, td { padding: .35rem .6rem; border-bottom: 1px solid var(--line); text-align: left; white-space: nowrap; }
    th { color: var(--soft); font-size: .7rem; text-transform: uppercase; letter-spacing: .04em; } .num { text-align: right; font-variant-numeric: tabular-nums; }
    .how ol { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: .7rem; counter-reset: step; }
    .how li { padding: .75rem .85rem; border-radius: 10px; background: var(--raised); counter-increment: step; font-size: .82rem; }
    .how li b::before { content: counter(step) '. '; color: var(--noise); } .how li p { margin-top: .25rem; color: var(--soft); }
    @media (prefers-reduced-motion: reduce) { .plot i { animation: none; } }
  `],
})
export class RouteCheckDaysComponent {
  private readonly api = inject(ApiService);
  readonly parts = PARTS;

  readonly data = signal<RouteCheckDays | null>(null);
  @Input() set state(value: RouteCheckDays | null) { this.data.set(value); }
  readonly failed = signal(false);
  @Input() set unread(value: boolean) { this.failed.set(value); }
  /** Asks the page to read the state again. */
  @Output() readonly again = new EventEmitter<void>();

  readonly busy = signal(false);
  readonly message = signal<string | null>(null);
  readonly chosen = signal<string | null>(null);

  /** The oldest first, as time is read. */
  readonly days = computed(() => [...(this.data()?.days ?? [])].reverse());
  readonly savedDays  = computed(() => this.days().filter(d => d.saved));
  readonly storedDays = computed(() => this.days().filter(d => d.stored));
  readonly toJudge = computed(() => this.days().filter(d => d.saved && !d.stored));
  readonly older   = computed(() => this.days().filter(d => d.stored && !d.current));
  readonly most = computed(() => Math.max(1, ...this.storedDays().map(d => d.flights ?? 0)));
  readonly day  = computed(() => this.days().find(d => d.date === this.chosen()) ?? this.storedDays().at(-1) ?? this.days().at(-1) ?? null);
  readonly total = computed(() => {
    const kept = this.storedDays(), sum = (of: (d: RouteCheckDayState) => number | null) => kept.reduce((n, d) => n + (of(d) ?? 0), 0);
    const flights = sum(d => d.flights), deviated = sum(d => d.deviated), judged = deviated + sum(d => d.followed);
    return { flights, deviated, share: judged ? deviated / judged * 100 : 0 };
  });
  readonly status = computed(() => {
    const d = this.data()!;
    if (!d.routesLoaded) return { state: 'none', sign: '–', text: tr('No route is loaded for this airport: nothing can be judged.') };
    if (d.running) return { state: 'run', sign: '●', text: tr('Judging {0}…', d.running) };
    if (d.lastError) return { state: 'bad', sign: '⚠', text: tr('The last look failed: {0}', d.lastError) };
    const late = this.toJudge().length;
    const last = d.lastPassUtc ? tr(d.lastStored ? 'Last look at {0}, {1} day(s) judged.' : 'Last look at {0}.', new Date(d.lastPassUtc).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }), d.lastStored) : tr('The first look comes a minute after the site starts.');
    return late ? { state: 'bad', sign: '!', text: `${tr('{0} day(s) saved and not judged yet.', late)} ${last}` } : { state: 'ok', sign: '✓', text: tr('Every saved day is judged. {0}', last) };
  });

  say(x: RouteCheckDayState): string {
    return !x.stored ? `${x.date}${colon()}${x.saved ? tr('flights saved, not judged yet') : tr('flights not saved')}`
      : `${x.date}${colon()}${tr('{0} followed, {1} deviations, {2} not assessable, {3} no route flown', x.followed, x.deviated, x.notAssessable, x.noRoute)}${x.current ? '' : `, ${tr('judged with older rules')}`}`;
  }

  /** The days asked follow one another or not: the server takes a range, and skips what is not ready. */
  compute(days: readonly RouteCheckDayState[]): void {
    if (!days.length || this.busy()) return;
    const dates = days.map(d => d.date).sort();
    this.busy.set(true);
    this.message.set(tr('Judging {0}…', dates.length === 1 ? dates[0] : `${dates[0]} → ${dates.at(-1)}`));
    this.api.computeRouteCheckDays(dates[0], dates.at(-1)!).subscribe({
      next: answer => { this.busy.set(false); this.message.set(tr('{0} day(s) judged and kept.', answer.done.length) + (answer.skipped.length ? ` ${tr('{0} skipped (not saved)', answer.skipped.length)}.` : '')); this.again.emit(); },
      error: e => { this.busy.set(false); this.message.set(fromServer(e?.error?.detail) ?? tr('The days could not be judged.')); },
    });
  }
}

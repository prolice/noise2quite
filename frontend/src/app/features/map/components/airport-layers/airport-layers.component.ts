import { RouterLink } from '@angular/router';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { HelpComponent } from '../../../../core/help/help.component';
import { TextPipe, tr } from '../../../../core/i18n/i18n';
import { AERO_LAYERS, RESTRICTED_AERO_LAYERS, AeroLayer, FixRole, NavaidKind } from '../../../../core/models/aero.models';
import { AeroItem, AeroLayersService } from '../../aero/aero-layers.service';
import { NAVAID_NAMES, fixSymbol, navaidSymbol } from '../../aero/aero-symbols';

interface Row { id: AeroLayer; name: string; about: string }

/** The window of the layers of the airport: what is drawn behind the noise, how strongly, and what each sign means. */
@Component({
  selector: 'app-airport-layers',
  standalone: true,
  imports: [HelpComponent, TextPipe, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-labelledby="al-title">
      <header class="al__head"><h2 id="al-title">{{ 'Airport layers' | t }}@if (aero.data(); as d) { <small>{{ d.icao }}</small> }</h2><app-help topic="aero"/>
        <button type="button" (click)="aero.open.set(false)" [attr.aria-label]="'Close this window' | t" [title]="'Close' | t">✕</button></header>

      @if (aero.state() === 'none') {
        <p class="al__none">{{ 'Nothing is published on this site for this airport yet.' | t }}</p>
      } @else if (aero.data(); as d) {
        <div class="al__tabs" role="tablist">
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'layers'" (click)="tab.set('layers')">{{ 'Layers' | t }}</button>
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'legend'" (click)="tab.set('legend')">{{ 'Legend' | t }}</button>
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'sources'" (click)="tab.set('sources')">{{ 'Sources' | t }}</button>
        </div>

        <div class="al__body" tabindex="0" role="region" aria-labelledby="al-title">
          @if (tab() === 'layers') {
            <div class="al__all">
              <button type="button" (click)="aero.showAll(true)">{{ 'Show all' | t }}</button>
              <button type="button" (click)="aero.showAll(false)">{{ 'Hide all' | t }}</button>
            </div>
            @for (row of rows; track row.id) {
              @if ((row.id === 'depCorridors' || row.id === 'appCorridors') && !aero.counts()[row.id]) {
                @if (row.id === 'depCorridors' && aero.access.offered()) {
                  <div class="al__locked">
                    <span aria-hidden="true">🔓</span>
                    <p><b>{{ 'Departure and approach corridors' | t }}</b>
                      {{ 'Hand in the official charts of the airport in your profile: the corridors of its routes are then drawn here, and each past flight says whether it stayed inside.' | t }}
                      <a routerLink="/account">{{ 'Open my profile' | t }}</a></p>
                  </div>
                }
              } @else if (restricted.includes(row.id) && !aero.counts()[row.id]) {
                @if (row.id === 'fixes') {
                  <div class="al__locked">
                    <span aria-hidden="true">🔒</span>
                    <p><b>{{ 'Points, routes and approaches' | t }}</b>
                      @if (!aero.allowed()) { {{ 'Reserved for advanced accounts: the publisher of these data restricts who may receive them.' | t }} }
                      @else if (aero.routesState() === 'loading') { {{ 'Loading…' | t }} }
                      @else { {{ 'Not loaded on this server for this airport.' | t }} }</p>
                  </div>
                }
              } @else if (aero.counts()[row.id]; as count) {
                <div class="al__layer" [class.is-on]="aero.shown(row.id)">
                  <button type="button" class="al__switch" role="switch" [attr.aria-checked]="aero.shown(row.id)" [attr.aria-label]="row.name" (click)="aero.toggle(row.id)"><i></i></button>
                  <button type="button" class="al__name" [attr.aria-expanded]="unfolded() === row.id" (click)="unfolded.set(unfolded() === row.id ? null : row.id)">
                    <span class="al__dot al__dot--{{ row.id }}" aria-hidden="true"></span>
                    <span><b>{{ row.name }}</b><small>{{ row.about }}</small></span><em>{{ count }}</em><span class="al__caret" aria-hidden="true">▾</span>
                  </button>
                </div>
                @if (unfolded() === row.id) {
                  @if ((row.id === 'sid' || row.id === 'star' || row.id === 'approach' || row.id === 'depCorridors' || row.id === 'appCorridors') && aero.runways().length > 1) {
                    <div class="al__chips" role="group" [attr.aria-label]="'Runway' | t">
                      <button type="button" [attr.aria-pressed]="aero.runway() === null" (click)="aero.setRunway(null)">{{ 'All runways' | t }}</button>
                      @for (r of aero.runways(); track r) { <button type="button" [attr.aria-pressed]="aero.runway() === r" (click)="aero.setRunway(r)">{{ r }}</button> }
                    </div>
                  }
                  @if (row.id === 'depCorridors' || row.id === 'appCorridors') {
                    <div class="al__chips"><button type="button" (click)="aero.setCorridors(row.id, true)">{{ 'All' | t }}</button><button type="button" (click)="aero.setCorridors(row.id, false)">{{ 'None' | t }}</button></div>
                  }
                  <ul class="al__items">
                    @for (item of itemsOf(row.id); track item.id) {
                      <li>@if (item.id.startsWith('cor-')) { <input type="checkbox" [checked]="aero.corridorOn(item.id.slice(4))" (change)="aero.toggleCorridor(item.id.slice(4))" [attr.aria-label]="'Show the corridor {0}' | t:item.title"> }<button type="button" (click)="aero.locate(item)" [title]="'Show {0} on the map' | t:item.title">
                        <i [innerHTML]="safe(item.symbol)"></i><span><b>{{ item.title }}</b><small>{{ item.about }}</small></span><span aria-hidden="true">🎯</span></button></li>
                    }
                  </ul>
                }
              }
            }
            <div class="al__tune">
              <label class="al__check"><input type="checkbox" [checked]="aero.names()" (change)="aero.setNames($any($event.target).checked)"> {{ 'Names on the map' | t }}</label>
              <label class="al__range">{{ 'Strength' | t }}
                <input type="range" min="20" max="100" step="5" [value]="aero.strength() * 100" (input)="aero.setStrength(+$any($event.target).value / 100)" [attr.aria-valuetext]="(aero.strength() * 100).toFixed(0) + ' %'">
                <output>{{ (aero.strength() * 100).toFixed(0) }} %</output></label>
            </div>
          } @else if (tab() === 'legend') {
            <h3>{{ 'Radio beacons' | t }}</h3>
            <dl class="al__legend">
              @for (k of navaidKinds(); track k) { <div><dt [innerHTML]="safe(navaid(k))"></dt><dd><b>{{ navaidNames[k] }}</b><small>{{ navaidAbout[k] }}</small></dd></div> }
            </dl>
            @if (aero.allowed()) {
            <h3>{{ 'Points' | t }}</h3>
            <dl class="al__legend">
              @for (f of fixKinds; track f.name) { <div><dt [innerHTML]="safe(f.symbol)"></dt><dd><b>{{ f.name }}</b><small>{{ f.about }}</small></dd></div> }
            </dl>
            }
            <h3>{{ 'Lines' | t }}</h3>
            <dl class="al__legend">
              @for (l of lines(); track l.name) { <div><dt><span class="al__line al__line--{{ l.id }}"></span></dt><dd><b>{{ l.name }}</b><small>{{ l.about }}</small></dd></div> }
            </dl>
          } @else {
            <p class="al__warn"><b>{{ 'Not for navigation.' | t }}</b> {{ 'These layers are a simplified picture for the people who live around the airport. Pilots use the official publication only.' | t }}</p>
            @if (d.airac) { <p>{{ 'Edition read: {0}.' | t:d.airac }} {{ 'It may have changed since: only the current official publication is valid.' | t }}</p> }
            <p>{{ 'This site is independent. The publisher of these data did not make, check or approve this picture, and is not responsible for it.' | t }}</p>
            @if (aero.allowed()) { <p class="al__warn">{{ 'The named points and the routes are sent to your account only. Do not copy them or pass them on.' | t }}</p> }
            <ul class="al__sources">
              @for (s of d.sources; track s.id) { <li><a [href]="s.url" target="_blank" rel="noopener">{{ s.name }}</a><small>{{ 'Positions and names read in this publication, then redrawn by this site.' | t }}</small></li> }
            </ul>
            @if (aero.mayLoad()) {
              <label class="al__load">{{ 'Administrator: load the points and routes of this airport (JSON)' | t }}
                <input type="file" accept=".json,application/json" (change)="send($event)"></label>
              @if (aero.loadResult(); as r) { <p role="status" [class.al__bad]="!r.ok">{{ r.text }}</p> }
            }
            <a class="al__more" href="#/docs/references" target="_blank" rel="noopener">{{ 'Every text and source this site relies on' | t }} →</a>
          }
        </div>
      } @else { <p class="al__none" role="status">{{ 'Loading…' | t }}</p> }
    </section>`,
  styles: `
    :host { position: absolute; z-index: var(--z-window); top: 58px; right: 12px; width: min(350px, calc(100% - 20px)); max-height: calc(100% - 100px - var(--replay-h, 0px)); display: flex;
      font: .8rem/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #1f2937; cursor: default;
      --sid: #0f766e; --star: #b45309; --app: #6d28d9; --ctr: #1d4ed8; --ink: #1b3a6b; }
    section { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: hidden; background: #fff; border-radius: 12px; box-shadow: 0 10px 28px rgba(0, 0, 0, .22); animation: al-in .22s cubic-bezier(.2, .9, .3, 1.15); }
    @keyframes al-in { from { opacity: 0; transform: translateY(-8px) scale(.98); } }
    header { display: flex; align-items: center; min-height: 44px; padding: 0 .7rem; color: #fff; background: linear-gradient(135deg, #1e3a8a, #1d4ed8); cursor: move; }
    h2 { flex: 1; margin: 0; font-size: .86rem; } h2 small { display: inline; color: inherit; margin-left: .5rem; padding: 1px 6px; border-radius: 4px; background: rgba(255, 255, 255, .18); font: 700 .68rem ui-monospace, Menlo, Consolas, monospace; letter-spacing: .06em; }
    header button { width: 30px; height: 30px; color: #fff; background: rgba(255, 255, 255, .15); border: 1px solid rgba(255, 255, 255, .25); border-radius: 5px; }
    button { font: inherit; color: inherit; cursor: pointer; } :is(button, a, input, .al__body):focus-visible { outline: 2px solid #1d4ed8; outline-offset: 1px; } header button:focus-visible { outline-color: #fff; }
    h3 { margin: .8rem 0 .3rem; font-size: .68rem; letter-spacing: .08em; text-transform: uppercase; color: #475569; } h3:first-child { margin-top: .3rem; }
    small { display: block; color: #475569; font-size: .72rem; } p { margin: .4rem 0; }
    .al__none { padding: 1rem; color: #475569; }
    .al__tabs { display: flex; gap: 2px; padding: 6px 6px 0; background: #eef2f9; }
    .al__tabs button { flex: 1; min-height: 32px; border: 0; border-radius: 8px 8px 0 0; background: none; font-weight: 600; color: #475569; }
    .al__tabs [aria-selected='true'] { background: #fff; color: #1e3a8a; box-shadow: 0 -2px 0 #1d4ed8 inset; }
    .al__body { overflow: auto; padding: .6rem .7rem .7rem; scrollbar-width: thin; }
    .al__all { display: flex; gap: 6px; margin-bottom: .4rem; }
    .al__all button, .al__chips button { min-height: 28px; padding: 0 .7rem; border: 1px solid #cbd5e1; border-radius: 999px; background: #f8fafc; font-size: .72rem; font-weight: 600; }
    .al__chips { display: flex; flex-wrap: wrap; gap: 5px; margin: .2rem 0 .4rem 2.9rem; } .al__chips [aria-pressed='true'] { color: #fff; background: #1d4ed8; border-color: #1d4ed8; }
    .al__layer { display: flex; align-items: center; gap: .5rem; padding: 2px 0; border-top: 1px solid #eef2f7; }
    .al__switch { flex: none; width: 36px; height: 22px; padding: 2px; border: 0; border-radius: 999px; background: #cbd5e1; transition: background .2s; }
    .al__switch i { display: block; width: 18px; height: 18px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0, 0, 0, .3); transition: transform .2s cubic-bezier(.3, 1.4, .5, 1); }
    .al__switch[aria-checked='true'] { background: #1d4ed8; } .al__switch[aria-checked='true'] i { transform: translateX(14px); }
    .al__name { flex: 1; min-width: 0; display: flex; align-items: center; gap: .5rem; min-height: 44px; padding: 0; border: 0; background: none; text-align: left; }
    .al__name > span:nth-child(2) { flex: 1; min-width: 0; } .al__name em { font-style: normal; font-size: .7rem; font-weight: 700; color: #475569; padding: 1px 7px; border-radius: 999px; background: #eef2f7; }
    .al__layer:not(.is-on) .al__name { opacity: .6; }
    .al__caret { color: #64748b; transition: transform .2s; } [aria-expanded='true'] > .al__caret { transform: rotate(180deg); }
    .al__dot { flex: none; width: 12px; height: 12px; border-radius: 3px; background: var(--ink); }
    .al__dot--sid { background: var(--sid); } .al__dot--star { background: var(--star); } .al__dot--approach { background: var(--app); }
    .al__dot--depCorridors { background: color-mix(in srgb, var(--sid) 25%, transparent); border: 2px dashed var(--sid); } .al__dot--appCorridors { background: color-mix(in srgb, var(--app) 25%, transparent); border: 2px dashed var(--app); } .al__dot--airspace { background: none; border: 2px dashed var(--ctr); } .al__dot--runways { background: #334155; } .al__dot--fixes { border-radius: 50%; transform: rotate(45deg); border-radius: 2px; }
    .al__items { margin: 0 0 .5rem 2.9rem; padding: 0; list-style: none; max-height: 220px; overflow: auto; scrollbar-width: thin; border-left: 2px solid #e2e8f0; }
    .al__items li { display: flex; align-items: center; } .al__items input { flex: none; width: 16px; height: 16px; margin: 0 .2rem 0 .5rem; accent-color: #1d4ed8; }
    .al__items button { display: flex; align-items: center; gap: .5rem; flex: 1; min-width: 0; min-height: 36px; padding: 2px .4rem; border: 0; border-radius: 6px; background: none; text-align: left; }
    .al__items button:hover { background: #eff6ff; } .al__items i { flex: none; display: grid; place-items: center; width: 22px; color: var(--ink); } .al__items button > span:nth-child(2) { flex: 1; min-width: 0; }
    .al__items b { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: .76rem; } .al__items small { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .al__tune { margin-top: .6rem; padding-top: .6rem; border-top: 1px solid #e2e8f0; display: grid; gap: .5rem; }
    .al__check { display: flex; align-items: center; gap: .5rem; min-height: 28px; } .al__check input { width: 16px; height: 16px; accent-color: #1d4ed8; }
    .al__range { display: grid; grid-template-columns: auto 1fr 3.2em; align-items: center; gap: .6rem; } .al__range input { accent-color: #1d4ed8; } output { text-align: right; font-variant-numeric: tabular-nums; color: #475569; }
    .al__legend { margin: 0; display: grid; gap: 2px; } .al__legend div { display: flex; align-items: center; gap: .7rem; min-height: 38px; }
    .al__legend dt { flex: none; display: grid; place-items: center; width: 34px; color: var(--ink); } .al__legend dd { margin: 0; }
    .al__line { display: block; width: 30px; height: 0; border-top: 3px solid var(--ink); }
    .al__line--sid { border-color: var(--sid); } .al__line--star { border-color: var(--star); } .al__line--approach { border-color: var(--app); } .al__line--drawn { border-top-style: dashed; border-color: var(--sid); }
    .al__line--airspace { border-top: 2px dashed var(--ctr); } .al__line--axis { border-top: 1.5px dotted var(--ink); }
    .al__line--beam { width: 0; height: 0; border: 0; border-left: 30px solid var(--ink); border-top: 4px solid transparent; border-bottom: 4px solid transparent; opacity: .6; }
    .al__locked { display: flex; gap: .6rem; margin: .35rem 0; padding: .5rem .6rem; border-radius: 8px; background: #f1f5f9; color: #334155; p { margin: 0; } b { display: block; } }
    .al__load { display: grid; gap: .3rem; margin: .6rem 0 .2rem; padding-top: .6rem; border-top: 1px solid #e2e8f0; font-weight: 600; input { font: inherit; font-weight: 400; } } .al__bad { color: #b91c1c; }
    .al__warn { padding: .5rem .6rem; border-left: 3px solid #b45309; border-radius: 0 6px 6px 0; background: #fffbeb; color: #78350f; }
    .al__sources { margin: .4rem 0; padding: 0; list-style: none; display: grid; gap: .5rem; } a { color: #1d4ed8; font-weight: 600; } .al__more { display: inline-block; margin-top: .3rem; }
    @media (max-width: 640px) { :host { top: 54px; right: 10px; left: 10px; width: auto; } }
    @media (prefers-reduced-motion: reduce) { section { animation: none; } .al__switch, .al__switch i, .al__caret { transition: none; } }
  `,
})
export class AirportLayersComponent {
  readonly aero = inject(AeroLayersService);
  private readonly sanitizer = inject(DomSanitizer);
  readonly tab = signal<'layers' | 'legend' | 'sources'>('layers');
  readonly unfolded = signal<AeroLayer | null>(null);

  readonly rows: Row[] = ([
    ['runways',  tr('Runways'),              tr('With their axis, where aircraft line up')],
    ['navaids',  tr('Radio beacons'),        tr('VOR, DME, NDB and landing systems')],
    ['fixes',    tr('Points'),               tr('Named points of the routes')],
    ['sid',      tr('Departure routes'),     tr('SID: from the runway to the airways')],
    ['star',     tr('Arrival routes'),       tr('STAR: from the airways to the approach')],
    ['approach', tr('Approaches'),           tr('The last miles to the runway')],
    ['depCorridors', tr('Departure corridors'), tr('Where a departure is taken to follow its route')],
    ['appCorridors', tr('Approach corridors'),  tr('Where a landing is taken to follow its approach')],
    ['airspace', tr('Controlled airspace'),  tr('Where the tower and the approach give orders')],
  ] as const).map(([id, name, about]) => ({ id, name, about }));

  readonly navaidNames = NAVAID_NAMES;
  readonly navaidAbout: Record<NavaidKind, string> = {
    VOR: tr('Gives the direction to the beacon'), VORDME: tr('Direction and distance'), DME: tr('Gives the distance to the beacon'),
    TACAN: tr('Military: direction and distance'), VORTAC: tr('VOR and TACAN at the same place'), NDB: tr('Older beacon: the needle points at it'),
    LOC: tr('Landing system: left or right of the axis'), GP: tr('Landing system: above or under the slope'), MARKER: tr('Says the distance left on the approach'),
  };
  /** Those of this airport first; the others are of no use to its neighbours. */
  readonly navaidKinds = computed(() => [...new Set((this.aero.data()?.navaids ?? []).map(n => n.kind))]);
  readonly fixKinds = ([
    ['waypoint', false, tr('Waypoint'),             tr('The aircraft turns before it')],
    ['waypoint', true,  tr('Fly-over waypoint'),    tr('The aircraft must pass above it')],
    ['iaf',      false, tr('Initial approach fix'), tr('Where the approach begins')],
    ['if',       false, tr('Intermediate fix'),     tr('Lined up, before the descent')],
    ['faf',      false, tr('Final approach fix'),   tr('Where the last descent begins')],
    ['hold',     false, tr('Holding point'),        tr('Aircraft wait here in a racetrack')],
  ] as [FixRole, boolean, string, string][]).map(([role, over, name, about]) => ({ symbol: fixSymbol(role, over, 20), name, about }));
  readonly lines = computed(() => this.allLines.filter(l => this.aero.allowed() || !['sid', 'star', 'drawn'].includes(l.id)));
  private readonly allLines = [
    { id: 'sid',      name: tr('Departure route (SID)'),  about: tr('Nominal line: aircraft spread around it') },
    { id: 'star',     name: tr('Arrival route (STAR)'),   about: tr('Nominal line: aircraft spread around it') },
    { id: 'drawn',    name: tr('Dashed route'),           about: tr('Line drawn from the text of the procedure') },
    { id: 'beam',     name: tr('Landing system beam'),    about: tr('Points at the runway it serves') },
    { id: 'axis',     name: tr('Runway axis'),            about: tr('Ten nautical miles on each side') },
    { id: 'airspace', name: tr('Controlled airspace'),    about: tr('Its limit on the ground') },
  ];

  navaid(kind: NavaidKind): string { return navaidSymbol(kind, 26); }
  itemsOf(layer: AeroLayer): AeroItem[] { return this.aero.items().filter(i => i.layer === layer); }
  /** Signs drawn by this site, not text from anywhere else. */
  safe(svg: string): SafeHtml { return this.sanitizer.bypassSecurityTrustHtml(svg); }
  readonly layers = AERO_LAYERS;
  readonly restricted = RESTRICTED_AERO_LAYERS;

  send(event: Event): void {
    const input = event.target as HTMLInputElement, file = input.files?.[0];
    if (file) void this.aero.sendRoutes(file);
    input.value = '';
  }
}

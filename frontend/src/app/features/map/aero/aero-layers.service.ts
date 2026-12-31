import { HttpClient } from '@angular/common/http';
import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import * as L from 'leaflet';
import { aeroOf, runwaySize } from '../../../core/airport/aero-of-sheet';
import { AirportService } from '../../../core/services/airport.service';
import { AERO_LAYERS, AeroData, AeroLayer, AeroRoutes, Fix, Navaid, PublicAeroData, RESTRICTED_AERO_LAYERS } from '../../../core/models/aero.models';
import { AuthService } from '../../../core/auth/auth.service';
import { RouteCorridor, RouteCorridors } from '../../../core/models/route-check.models';
import { RouteAccessService } from '../../../core/services/route-access.service';
import { environment } from '../../../../environments/environment';
import { tr } from '../../../core/i18n/i18n';
import { storage } from '../../../core/utils/safe-storage';
import { NM, ahead, arrowsAlong, localizerBeam, rounded, runwayOutline } from './aero-geometry';
import { NAVAID_NAMES, fixSymbol, navaidSymbol } from './aero-symbols';

const KEY = 'n2q.airport-layers';
/** Behind the tracks, the stations and the aircraft: these are a background. */
const PANES: Record<AeroLayer, number> = { airspace: 405, depCorridors: 407, appCorridors: 408, approach: 410, star: 412, sid: 414, runways: 418, fixes: 422, navaids: 424 };
const FIRST: readonly AeroLayer[] = ['runways', 'navaids', 'sid', 'star'];
/** Under this zoom the names would cover each other. */
const NAMES_FROM_ZOOM = 10;

interface Kept { shown: AeroLayer[]; names: boolean; strength: number; runway: string | null;
  /** The corridors left out, by the name of their route: a new route is shown. */
  hidden: string[] }
export interface AeroItem { id: string; layer: AeroLayer; title: string; about: string; at: [number, number]; symbol: string }

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const layerOf = (p: AeroRoutes['procedures'][number]): AeroLayer => p.kind === 'SID' ? 'sid' : p.kind === 'STAR' ? 'star' : 'approach';

/**
 * The published elements of the airport on the flat map: runways, radio beacons, points, departure and arrival routes,
 * controlled airspace. Runways, beacons and airspace come from a file of the site. The named points and the routes come
 * from the server, for the accounts allowed to receive them only: their publisher restricts their redistribution.
 * What is shown is remembered in this browser.
 */
@Injectable({ providedIn: 'root' })
export class AeroLayersService {
  private readonly http = inject(HttpClient);
  private readonly airport = inject(AirportService);
  private map: L.Map | null = null;
  private readonly groups = new Map<AeroLayer, L.LayerGroup>();
  private readonly drawn = new Map<string, L.Layer[]>();
  private readonly auth = inject(AuthService);
  readonly access = inject(RouteAccessService);
  /** The corridors in which the flights are judged: for the accounts that handed in the official charts. */
  readonly corridors = signal<RouteCorridor[]>([]);
  private asked = '';
  private readonly icao = signal('');
  private readonly open3d: { fly: ((at: [number, number]) => void) | null } = { fly: null };
  private credited = '';

  private readonly published = signal<PublicAeroData | null>(null);
  private readonly routes    = signal<AeroRoutes | null>(null);
  readonly data = computed<AeroData | null>(() => {
    const d = this.published(), r = this.routes();
    return d ? { ...d, fixes: r?.fixes ?? [], procedures: r?.procedures ?? [] } : null;
  });
  /** May this account receive the named points and the routes? */
  readonly allowed = computed(() => this.auth.hasPermission('Feature.ViewAirportProcedures'));
  readonly mayLoad = computed(() => this.auth.hasPermission('Feature.ViewAdminPanel'));
  /** 'none': the server holds no routes for this airport. */
  readonly routesState = signal<'loading' | 'ready' | 'none'>('none');
  /** What the last file sent by an administrator gave. */
  readonly loadResult = signal<{ ok: boolean; text: string } | null>(null);
  /** The choices of the person, for the 3D view. */
  readonly view = computed(() => this.kept());
  /** 'none': this airport has no file. */
  readonly state   = signal<'loading' | 'ready' | 'none'>('loading');
  readonly open    = signal(false);
  private readonly kept = signal<Kept>(this.read());
  readonly names    = computed(() => this.kept().names);
  readonly strength = computed(() => this.kept().strength);
  readonly runway   = computed(() => this.kept().runway);
  /** The corridors to draw, flat and in relief: those of the runway chosen, less the ones left out one by one. */
  readonly keptCorridors = computed(() => { const k = this.kept(); return this.corridors().filter(c => !k.hidden.includes(c.id) && !(k.runway && c.runway && c.runway !== k.runway)); });
  /** The one pointed at in the window: drawn stronger. */
  readonly pointed  = signal<string | null>(null);
  private readonly zoom = signal(11);

  readonly runways = computed(() => [...new Set((this.data()?.procedures ?? []).map(p => p.runway).filter(Boolean))].sort());
  readonly items = computed<AeroItem[]>(() => {
    const d = this.data();
    if (!d) return [];
    return [
      ...d.runways.map(r => ({ id: `rwy-${r.id}`, layer: 'runways' as const, title: tr('Runway {0}', r.id), about: `${runwaySize(r)}${r.surface ? ' · ' + r.surface : ''}`,
        at: [(r.ends[0].lat + r.ends[1].lat) / 2, (r.ends[0].lon + r.ends[1].lon) / 2] as [number, number], symbol: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="2" y="9" width="20" height="6" rx="1" fill="currentColor"/><path d="M5 12h14" stroke="#fff" stroke-width="1" stroke-dasharray="2 2"/></svg>' })),
      ...d.navaids.map(n => ({ id: `nav-${n.id}-${n.kind}`, layer: 'navaids' as const, title: `${n.id} · ${n.name}`, about: [NAVAID_NAMES[n.kind], n.frequency, n.channel, n.runway && tr('runway {0}', n.runway)].filter(Boolean).join(' · '),
        at: [n.lat, n.lon] as [number, number], symbol: navaidSymbol(n.kind, 18) })),
      ...d.fixes.map(f => ({ id: `fix-${f.id}`, layer: 'fixes' as const, title: f.id, about: roleName(f), at: [f.lat, f.lon] as [number, number], symbol: fixSymbol(f.role, f.flyOver, 16) })),
      ...d.procedures.map(p => ({ id: `proc-${p.id}`, layer: layerOf(p), title: p.id, about: [p.runway && tr('runway {0}', p.runway), p.via.join(' → ')].filter(Boolean).join(' · '),
        at: p.path[Math.floor(p.path.length / 2)], symbol: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M3 19 C8 19 9 6 21 5"/><path d="M16.5 3.5 21 5l-2.6 4"/></svg>' })),
      ...this.corridors().map(c => ({ id: `cor-${c.id}`, layer: (c.kind === 'SID' ? 'depCorridors' : 'appCorridors') as AeroLayer, title: c.id, about: [c.kind === 'SID' ? tr('Departure') : tr('Approach'), c.runway && tr('runway {0}', c.runway), tr('{0} NM drawn', c.lengthNm)].filter(Boolean).join(' · '),
        at: c.axis[Math.floor(c.axis.length / 2)], symbol: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" fill-opacity=".15" stroke="currentColor" stroke-width="1.6" stroke-dasharray="3 2" aria-hidden="true"><path d="M3 10l18-5v14L3 14z"/></svg>' })),
      ...d.airspaces.map(a => ({ id: `air-${a.id}`, layer: 'airspace' as const, title: a.name, about: `${tr('Class {0}', a.airClass)} · ${a.lower} – ${a.upper}`,
        at: centre(a.ring), symbol: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" fill-opacity=".12" stroke="currentColor" stroke-width="1.8" stroke-dasharray="3 2.4" aria-hidden="true"><path d="M4 7 12 3l8 5v9l-9 4-7-5z"/></svg>' })),
    ];
  });
  readonly counts = computed(() => {
    const n = Object.fromEntries(AERO_LAYERS.map(l => [l, 0])) as Record<AeroLayer, number>;
    for (const i of this.items()) n[i.layer]++;
    return n;
  });

  constructor() {
    effect(() => { this.data(); this.corridors(); this.kept(); this.pointed(); const names = this.names() && this.zoom() >= NAMES_FROM_ZOOM; untracked(() => this.draw(names)); });
    effect(() => storage.setItem(KEY, JSON.stringify(this.kept())));
    effect(() => { const icao = this.icao(), allowed = this.allowed(); untracked(() => this.readRoutes(icao, allowed)); });
    effect(() => { const icao = this.icao(), granted = this.access.granted(); untracked(() => this.readCorridors(icao, granted)); });
  }

  shown(layer: AeroLayer): boolean { return this.kept().shown.includes(layer); }
  toggle(layer: AeroLayer): void { this.kept.update(k => ({ ...k, shown: k.shown.includes(layer) ? k.shown.filter(l => l !== layer) : [...k.shown, layer] })); }
  showAll(on: boolean): void { this.kept.update(k => ({ ...k, shown: on ? AERO_LAYERS.filter(l => this.counts()[l] > 0 || RESTRICTED_AERO_LAYERS.includes(l) && k.shown.includes(l)) : [] })); }
  setNames(names: boolean): void { this.kept.update(k => ({ ...k, names })); }
  setStrength(strength: number): void { this.kept.update(k => ({ ...k, strength: Math.min(1, Math.max(0.2, strength)) })); }
  setRunway(runway: string | null): void { this.kept.update(k => ({ ...k, runway })); }
  /** The corridors of a layer, for the list where they are chosen one by one. */
  corridorsOf(layer: AeroLayer): RouteCorridor[] { return this.corridors().filter(c => (c.kind === 'SID' ? 'depCorridors' : 'appCorridors') === layer); }
  corridorOn(id: string): boolean { return !this.kept().hidden.includes(id); }
  /** Showing one turns its layer on. */
  toggleCorridor(id: string): void {
    const c = this.corridors().find(x => x.id === id), layer: AeroLayer = c?.kind === 'SID' ? 'depCorridors' : 'appCorridors', on = this.corridorOn(id);
    this.kept.update(k => ({ ...k, hidden: on ? [...k.hidden, id] : k.hidden.filter(h => h !== id), shown: on || k.shown.includes(layer) ? k.shown : [...k.shown, layer] }));
  }
  setCorridors(layer: AeroLayer, on: boolean): void {
    const ids = this.corridorsOf(layer).map(c => c.id);
    this.kept.update(k => ({ ...k, hidden: [...k.hidden.filter(h => !ids.includes(h)), ...(on ? [] : ids)], shown: !on || k.shown.includes(layer) ? k.shown : [...k.shown, layer] }));
  }

  /** The map of this visit of the page. */
  attach(map: L.Map): void {
    this.map = map;
    this.groups.clear();
    this.drawn.clear();
    this.credited = '';
    for (const layer of AERO_LAYERS) {
      const pane = map.getPane(`aero-${layer}`) ?? map.createPane(`aero-${layer}`);
      pane.style.zIndex = String(PANES[layer]);
      pane.classList.add('aero-pane');
      this.groups.set(layer, L.layerGroup());
    }
    this.zoom.set(map.getZoom());
    map.on('zoomend', () => this.zoom.set(map.getZoom()));
    this.draw(this.names() && this.zoom() >= NAMES_FROM_ZOOM);
  }

  load(icao: string): void {
    const wanted = icao.toLowerCase();
    if (!/^[a-z0-9]{4}$/.test(wanted) || wanted === this.asked) return;
    this.asked = wanted;
    this.state.set('loading');
    this.published.set(null);
    this.icao.set(wanted);
    this.http.get<PublicAeroData>(`aero/${wanted}.json`).subscribe({
      next:  d  => { if (this.asked === wanted) { this.published.set(d); this.state.set('ready'); } },
      error: () => {
        if (this.asked !== wanted) return;
        const known = this.airport.active(), sheet = known.icao.toLowerCase() === wanted ? aeroOf(known) : null;
        this.published.set(sheet);
        this.state.set(sheet ? 'ready' : 'none');
      },
    });
  }

  private proceduresUrl(icao: string): string { return `${environment.apiBaseUrl}/api/airports/${icao.toUpperCase()}/procedures`; }

  /** Asked again when the person signs in or out: what an account may see leaves the page with it. */
  private readRoutes(icao: string, allowed: boolean): void {
    this.routes.set(null);
    this.routesState.set(icao && allowed ? 'loading' : 'none');
    if (!icao || !allowed) return;
    this.http.get<AeroRoutes>(this.proceduresUrl(icao)).subscribe({
      next:  r  => { if (this.icao() === icao && this.allowed()) { this.routes.set({ fixes: r.fixes ?? [], procedures: r.procedures ?? [] }); this.routesState.set('ready'); } },
      error: () => { if (this.icao() === icao) this.routesState.set('none'); },
    });
  }

  private readCorridors(icao: string, granted: boolean): void {
    this.corridors.set([]);
    if (!icao || !granted) return;
    this.http.get<RouteCorridors>(`${environment.apiBaseUrl}/api/history/route-check/corridors`).subscribe({
      next:  c  => { if (this.icao() === icao && this.access.granted() && c.airport.toLowerCase() === icao) this.corridors.set(c.corridors); },
      error: () => undefined,
    });
  }

  /** An administrator gives the file of the named points and routes of this airport to the server. */
  async sendRoutes(file: File): Promise<void> {
    const icao = this.icao();
    if (!icao) return;
    let body: unknown;
    try { body = JSON.parse(await file.text()); } catch { this.loadResult.set({ ok: false, text: tr('This file is not JSON.') }); return; }
    this.http.put<{ fixes: number; procedures: number }>(this.proceduresUrl(icao), body).subscribe({
      next:  r => { this.loadResult.set({ ok: true, text: tr('{0} points and {1} routes loaded.', r.fixes, r.procedures) }); this.readRoutes(icao, this.allowed()); },
      error: e => this.loadResult.set({ ok: false, text: (e as { error?: { error?: string } })?.error?.error ?? tr('The server refused this file.') }),
    });
  }

  /** The 3D view says how to fly to a place while it is open. */
  use3d(fly: ((at: [number, number]) => void) | null): void { this.open3d.fly = fly; }

  /** Brings it to the middle of the map, shown if its layer was off. */
  locate(item: AeroItem): void {
    if (item.id.startsWith('cor-') && !this.corridorOn(item.id.slice(4))) this.toggleCorridor(item.id.slice(4));
    if (!this.shown(item.layer)) this.toggle(item.layer);
    this.open3d.fly?.(item.at);
    this.map?.flyTo(item.at, Math.max(this.map.getZoom(), item.layer === 'runways' ? 13 : 11), { duration: 0.8 });
    this.pointed.set(item.id);
    setTimeout(() => { if (this.pointed() === item.id) this.pointed.set(null); }, 4000);
  }

  private draw(names: boolean): void {
    const map = this.map, d = this.data();
    if (!map) return;
    for (const [layer, group] of this.groups) {
      group.clearLayers();
      const pane = map.getPane(`aero-${layer}`);
      if (pane) pane.style.opacity = String(this.strength());
      if (d && this.shown(layer)) group.addTo(map); else group.remove();
    }
    this.credit(d && AERO_LAYERS.some(l => this.shown(l)) ? d.credit ?? '' : '');
    if (!d) return;
    const add = (layer: AeroLayer, ...made: L.Layer[]) => { if (this.shown(layer)) for (const m of made) this.groups.get(layer)!.addLayer(m); };
    const hot = this.pointed();

    for (const a of d.airspaces) {
      const pane = 'aero-airspace', on = hot === `air-${a.id}`;
      add('airspace',
        L.polygon(a.ring, { pane, className: `aero-air aero-air--${a.kind.toLowerCase()}${on ? ' is-pointed' : ''}`, weight: on ? 3 : 1.6, dashArray: '10 5', fillOpacity: on ? 0.12 : 0 })
          .bindTooltip(`<b>${esc(a.name)}</b><br>${esc(tr('Class {0}', a.airClass))} · ${esc(a.lower)} – ${esc(a.upper)}`, { sticky: true, className: 'aero-tip' }));
    }

    for (const r of d.runways) {
      const [a, b] = r.ends, pane = 'aero-runways';
      for (const [end, other] of [[a, b], [b, a]] as const) {
        // The axis of the runway, ten nautical miles out: where the aircraft line up.
        add('runways', L.polyline([[end.lat, end.lon], ahead(end.lat, end.lon, other.bearing, 10 * NM)], { pane, className: 'aero-axis', weight: 1, dashArray: '2 7', interactive: false }));
        if (end.ils) {
          const beam = localizerBeam([end.lat, end.lon], end.bearing);
          add('navaids',
            L.polygon(beam.outline, { pane: 'aero-navaids', className: 'aero-beam', weight: 1.1, fillOpacity: 0 })
              .bindTooltip(`<b>ILS ${esc(end.id)}</b><br>${esc(end.ils)}`, { sticky: true, className: 'aero-tip' }),
            L.polygon(beam.half, { pane: 'aero-navaids', className: 'aero-beam aero-beam--half', weight: 0, fillOpacity: 0.28, interactive: false }));
        }
        if (names) add('runways', L.marker(ahead(end.lat, end.lon, other.bearing, 260), { pane, interactive: false, keyboard: false,
          icon: L.divIcon({ className: 'aero-rwy-name', html: `<b>${esc(end.id)}</b>`, iconSize: [30, 16] }) }));
      }
      const [from, to] = r.pavement ?? [[a.lat, a.lon], [b.lat, b.lon]];
      add('runways', L.polygon(runwayOutline(from, to, Math.max(r.widthM ?? 0, 45)), { pane, className: `aero-runway${hot === `rwy-${r.id}` ? ' is-pointed' : ''}`, weight: 1, fillOpacity: 1 })
        .bindTooltip(`<b>${esc(tr('Runway {0}', r.id))}</b><br>${runwaySize(r)}${r.surface ? ' · ' + esc(r.surface) : ''}`, { sticky: true, className: 'aero-tip' }));
    }

    const only = this.runway();
    // Routes that share their first miles have the same corridor there: each outline is drawn once.
    const outlines = new Set<string>();
    for (const c of this.keptCorridors()) {
      const layer: AeroLayer = c.kind === 'SID' ? 'depCorridors' : 'appCorridors', pane = `aero-${layer}`, on = hot === `cor-${c.id}`, kind = c.kind === 'SID' ? 'sid' : 'app';
      const tip = `<b>${esc(c.id)}</b> <i>${esc(tr('corridor'))}</i>${c.runway ? '<br>' + esc(tr('runway {0}', c.runway)) : ''}<br>${esc(c.kind === 'SID' ? tr('{0} NM drawn', c.lengthNm) : tr('Judged on the last {0} NM', c.lengthNm))}`;
      const key = c.ring.map(p => p.join(',')).join(' ');
      add(layer, L.polygon(c.ring, { pane, className: `aero-corridor aero-corridor--${kind}${on ? ' is-pointed' : ''}`, weight: on ? 2.8 : kind === 'app' ? 2 : 1.4, dashArray: kind === 'app' ? undefined : '6 5', fillOpacity: on ? 0.22 : outlines.has(key) ? 0 : kind === 'app' ? 0.22 : 0.03, opacity: outlines.has(key) && !on ? 0 : 1 })
        .bindTooltip(tip, { sticky: true, className: 'aero-tip' }));
      outlines.add(key);
    }
    const labels = new Map<string, { layer: AeroLayer; kind: string; at: [number, number]; ids: string[] }>();
    for (const p of d.procedures) {
      if (only && p.runway && p.runway !== only) continue;
      const layer = layerOf(p), pane = `aero-${layer}`, on = hot === `proc-${p.id}`, kind = p.kind.toLowerCase();
      // A departure is drawn as it is judged, turns included, when its corridor is known.
      const axis = p.kind === 'SID' ? this.corridors().find(c => c.id === p.id)?.axis : undefined, line = axis ? [p.path[0], ...axis] : rounded(p.path);
      const tip = `<b>${esc(p.id)}</b> <i>${p.kind}</i>${p.runway ? '<br>' + esc(tr('runway {0}', p.runway)) : ''}${p.via.length ? '<br>' + esc(p.via.join(' → ')) : ''}${p.approximate ? '<br><em>' + esc(tr('Line drawn from the text of the procedure')) + '</em>' : ''}`;
      add(layer,
        L.polyline(line, { pane, className: 'aero-proc-halo', weight: on ? 9 : 6, interactive: false }),
        L.polyline(line, { pane, className: `aero-proc aero-proc--${kind}${on ? ' is-pointed' : ''}`, weight: on ? 3.4 : 2, dashArray: p.approximate ? '7 6' : undefined }).bindTooltip(tip, { sticky: true, className: 'aero-tip' }),
        ...arrowsAlong(p.path).map(arrow => L.marker(arrow.at, { pane, interactive: false, keyboard: false,
          icon: L.divIcon({ className: `aero-arrow aero-arrow--${kind}`, iconSize: [14, 14], html: `<svg viewBox="0 0 14 14" width="14" height="14" style="transform:rotate(${arrow.bearing.toFixed(0)}deg)" aria-hidden="true"><path d="M7 1.5 11.5 12 7 9.4 2.5 12z" fill="currentColor"/></svg>` }) })));
      if (names && this.shown(layer)) {
        // Routes that end at the same point share one label.
        const at = p.kind === 'SID' ? p.path[p.path.length - 1] : p.path[0], key = `${kind}|${at[0]}|${at[1]}`;
        const label = labels.get(key) ?? { layer, kind, at, ids: [] as string[] };
        label.ids.push(p.id);
        labels.set(key, label);
      }
    }
    for (const l of labels.values()) add(l.layer, L.marker(l.at, { pane: `aero-${l.layer}`, interactive: false, keyboard: false,
      icon: L.divIcon({ className: `aero-chip aero-chip--${l.kind}`, html: `<span>${esc(shortList(l.ids))}</span>`, iconSize: [0, 0] }) }));

    for (const f of d.fixes) add('fixes', this.mark('fixes', [f.lat, f.lon], fixSymbol(f.role, f.flyOver, 16), 16, f.id, `<b>${esc(f.id)}</b><br>${esc(roleName(f))}`, names, hot === `fix-${f.id}`));
    for (const n of d.navaids) add('navaids', this.mark('navaids', [n.lat, n.lon], navaidSymbol(n.kind, 26), 26, n.id, navaidTip(n), names, hot === `nav-${n.id}-${n.kind}`, n.kind.toLowerCase()));
  }

  /** The source is named on the map itself for as long as one of its layers is drawn. */
  private credit(source: string): void {
    const text = source ? aeroCredit(source) : '';
    if (text === this.credited) return;
    if (this.credited) this.map?.attributionControl?.removeAttribution(this.credited);
    if (text) this.map?.attributionControl?.addAttribution(text);
    this.credited = text;
  }

  private mark(layer: AeroLayer, at: [number, number], symbol: string, size: number, name: string, tip: string, named: boolean, pointed: boolean, kind = ''): L.Marker {
    return L.marker(at, { pane: `aero-${layer}`, keyboard: false,
      icon: L.divIcon({ className: `aero-mark aero-mark--${layer}${kind ? ' aero-mark--' + kind : ''}${pointed ? ' is-pointed' : ''}`, iconSize: [size, size], iconAnchor: [size / 2, size / 2],
        html: `${symbol}${named ? `<span class="aero-mark__name">${esc(name)}</span>` : ''}` }) })
      .bindTooltip(tip, { direction: 'top', offset: [0, -size / 2], className: 'aero-tip' });
  }

  private read(): Kept {
    const first: Kept = { shown: [...FIRST], names: true, strength: 0.85, runway: null, hidden: [] };
    try {
      const k = JSON.parse(storage.getItem(KEY) ?? 'null') as Partial<Kept> | null;
      if (!k || !Array.isArray(k.shown)) return first;
      return { shown: k.shown.filter((l): l is AeroLayer => AERO_LAYERS.includes(l)), names: k.names !== false,
        strength: typeof k.strength === 'number' ? Math.min(1, Math.max(0.2, k.strength)) : first.strength, runway: typeof k.runway === 'string' ? k.runway : null,
        hidden: Array.isArray(k.hidden) ? k.hidden.filter(h => typeof h === 'string') : [] };
    } catch { return first; }
  }
}

function roleName(f: Fix): string {
  const role = { waypoint: tr('Waypoint'), iaf: tr('Initial approach fix'), if: tr('Intermediate fix'), faf: tr('Final approach fix'), hold: tr('Holding point') }[f.role ?? 'waypoint'];
  return f.flyOver ? `${role} · ${tr('to be flown over')}` : role;
}

function navaidTip(n: Navaid): string {
  return `<b>${esc(n.id)}</b> ${esc(n.name)}<br>${[NAVAID_NAMES[n.kind], n.frequency, n.channel].filter(Boolean).map(s => esc(s!)).join(' · ')}`
    + (n.runway ? `<br>${esc(tr('runway {0}', n.runway))}` : '') + (n.note ? `<br><em>${esc(n.note)}</em>` : '');
}

function centre(ring: readonly [number, number][]): [number, number] {
  return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
}

/** Written on the map, in 2D and in 3D. */
export const aeroCredit = (source: string): string => esc(tr('Airport layers: {0}, redrawn. Not for navigation.', source));

/** "SOPOK 1X · 2Y": the routes to one point differ by their last word only. */
export function shortList(ids: string[]): string {
  const [first, ...rest] = ids, stem = first.slice(0, first.lastIndexOf(' ') + 1);
  return stem && rest.every(id => id.startsWith(stem)) ? [first, ...rest.map(id => id.slice(stem.length))].join(' · ') : ids.join(' · ');
}

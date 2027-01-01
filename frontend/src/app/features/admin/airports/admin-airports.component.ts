import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import * as L from 'leaflet';
import { Observable } from 'rxjs';
import { airportCode, forgetAirport } from '../../../core/airport/airport-choice';
import { AuthService } from '../../../core/auth/auth.service';
import { AirportCoast, AirportSheet, AirportState, AirportSurvey, LandReturnChoice } from '../../../core/models/airport-admin.models';
import { AirportRunway } from '../../../core/models/airport.models';
import { DEFAULT_MAP_SETTINGS, getBasemapById } from '../../../core/models/basemap.models';
import { AdminService } from '../../../core/services/admin.service';
import { ApiService, VirtualNoisePointRaw } from '../../../core/services/api.service';
import { ThemeService } from '../../../core/theme.service';
import { TextPipe, tr } from '../../../core/i18n/i18n';
import { AdminAirportList } from '../shared/admin-bar.component';
import { AdminPageComponent } from '../shared/admin-page.component';
import { reasonOf } from '../shared/setting-lab';
import { measured, newRunway, nextStation, sameSheet, shownOf } from './airport-draft';

const STEPS = [tr('Airport'), tr('Runways and ground'), tr('Stations'), tr('Optional'), tr('Check and open')];
/** The fields that are numbers, as they are written in the form. */
type NumberField = 'lat' | 'lon' | 'elevationM' | 'geoidUndulationM' | 'radiusKm';
type TextField = 'iata' | 'name' | 'city' | 'country' | 'timezone';

/** The assistant that adds an airport, and changes those of the site. Nothing in the code knows which airports there are. */
@Component({
  selector: 'app-admin-airports',
  standalone: true,
  imports: [AdminPageComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-airports.component.html',
  styleUrls: ['../shared/setting-lab.scss', './admin-airports.component.scss'],
})
export class AdminAirportsComponent {
  private readonly admin   = inject(AdminService);
  private readonly api     = inject(ApiService);
  private readonly auth    = inject(AuthService);
  private readonly leaving = inject(DestroyRef);
  private readonly list    = inject(AdminAirportList);
  private readonly theme   = inject(ThemeService);
  readonly canSave     = this.auth.hasPermission('Feature.SwitchAirport');
  readonly canStations = this.auth.hasPermission('Feature.ManagePublicVnp') && this.auth.hasPermission('Feature.CreateVnp');
  readonly steps = STEPS;
  readonly credit  = '© OpenStreetMap, ODbL 1.0';
  readonly example = 'EBLG';
  readonly zones = Intl.supportedValuesOf('timeZone');
  readonly dark  = computed(() => this.theme.theme() === 'dark');

  readonly all    = signal<AirportState[] | null>(null);
  readonly draft  = signal<AirportSheet | null>(null);
  /** As the server has it; null while the airport is new. */
  readonly state  = computed(() => this.all()?.find(a => a.sheet.icao === this.draft()?.icao) ?? null);
  readonly changed = computed(() => !!this.draft() && !sameSheet(this.draft(), this.state()?.sheet ?? null));
  readonly step   = signal(0);
  readonly busy   = signal(false);
  readonly note   = signal<{ bad: boolean; text: string } | null>(null);
  readonly code   = signal('');
  readonly survey = signal<AirportSurvey | null>(null);
  readonly stations = signal<VirtualNoisePointRaw[]>([]);
  /** What counts as land, once it is asked for. */
  readonly coast = signal<AirportCoast | null>(null);
  /** The station being placed. */
  readonly placing  = signal<{ id: string; name: string; lat: number; lon: number } | null>(null);
  /** The ends of a runway being drawn. */
  readonly drawing  = signal<{ lat: number; lon: number }[] | null>(null);
  readonly sure     = signal<'open' | 'delete' | string | null>(null);
  readonly shown    = computed(() => { const s = this.state(); return s ? shownOf(s) : []; });
  readonly hasFlights = computed(() => this.state()?.lastDay != null);

  private readonly box = viewChild<ElementRef<HTMLElement>>('map');
  private map: L.Map | null = null;
  private readonly drawn = L.layerGroup();

  constructor() {
    this.leaving.onDestroy(() => this.list.forget());
    this.reload();
    effect(() => {
      const box = this.box()?.nativeElement;
      if (box && !this.map) this.openMap(box);
      if (!box && this.map) this.closeMap();
    });
    effect(() => { this.draft(); this.stations(); this.placing(); this.drawing(); this.coast(); this.step(); this.box(); untracked(() => this.draw()); });
    this.leaving.onDestroy(() => this.closeMap());
  }

  private ask<T>(question: Observable<T>, done: (answer: T) => void): void {
    this.busy.set(true); this.note.set(null); this.sure.set(null);
    question.pipe(takeUntilDestroyed(this.leaving)).subscribe({
      next: answer => { this.busy.set(false); done(answer); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.note.set({ bad: true, text: reasonOf(e) }); },
    });
  }
  private reload(): void { this.ask(this.admin.getAirportStates(), all => this.all.set(all)); }

  // ── Choosing an airport ───────────────────────────────────────────────────

  start(): void {
    const icao = this.code().trim().toUpperCase();
    if (!/^[A-Z0-9]{4}$/.test(icao)) { this.note.set({ bad: true, text: tr('Give the four characters of the airport.') }); return; }
    if (this.all()?.some(a => a.sheet.icao === icao)) { this.edit(icao); return; }
    this.ask(this.admin.proposeAirport(icao), p => {
      this.show(p.sheet);
      if (!p.known) this.note.set({ bad: false, text: tr('This code is not in the world list: fill in the sheet by hand.') });
    });
  }

  edit(icao: string): void {
    const found = this.all()?.find(a => a.sheet.icao === icao);
    if (!found) return;
    this.note.set(null);
    this.show(found.sheet);
    this.readStations(icao);
  }

  private show(sheet: AirportSheet): void {
    this.stations.set([]); this.survey.set(null); this.coast.set(null); this.step.set(0); this.sure.set(null); this.placing.set(null); this.drawing.set(null);
    this.draft.set(sheet);
    setTimeout(() => this.fit());
  }

  leave(): void {
    if (this.changed() && this.sure() !== 'leave') { this.sure.set('leave'); return; }
    this.draft.set(null); this.sure.set(null); this.code.set(''); this.note.set(null); this.reload();
  }

  // ── The sheet ─────────────────────────────────────────────────────────────

  text(field: TextField, value: string): void {
    this.draft.update(d => d && { ...d, [field]: field === 'iata' ? value.trim().toUpperCase() || null : value });
  }
  nightly(on: boolean): void { this.draft.update(d => d && { ...d, nightly: on }); }
  number(field: NumberField, value: string): void {
    const n = value.trim() === '' ? NaN : Number(value);
    if (Number.isFinite(n)) this.draft.update(d => d && { ...d, [field]: n });
    else if (field === 'geoidUndulationM') this.draft.update(d => d && { ...d, geoidUndulationM: null });
  }

  save(then: () => void = () => this.note.set({ bad: false, text: tr('Saved.') })): void {
    const sheet = this.draft();
    if (sheet) this.ask(this.admin.saveAirport(sheet), s => { this.keep(s); then(); });
  }
  private keep(s: AirportState): void {
    this.all.update(all => [...(all ?? []).filter(a => a.sheet.icao !== s.sheet.icao), s].sort((a, b) => a.sheet.icao.localeCompare(b.sheet.icao)));
    this.draft.set(s.sheet);
  }

  /** What was changed is saved first: the next steps need the airport to be on the server. */
  go(step: number): void {
    const move = () => { this.step.set(step); this.placing.set(null); this.drawing.set(null); if (step === 3) this.showCoast(); };
    if (this.changed() && this.canSave) this.save(move);
    else if (this.state()) { this.note.set(null); this.sure.set(null); move(); }
  }

  // ── Runways ───────────────────────────────────────────────────────────────

  readGround(): void {
    const sheet = this.draft();
    if (!sheet) return;
    this.ask(this.admin.surveyAirport(sheet.icao), found => {
      this.survey.set(found);
      this.draft.update(d => d && { ...d, runways: found.runways });
      this.save(() => { this.note.set({ bad: false, text: tr('Read and saved. Compare the runways with the official publication.') }); this.fit(); });
    });
  }
  setRunway(at: number, change: (r: AirportRunway) => AirportRunway): void {
    this.draft.update(d => d && { ...d, runways: d.runways.map((r, i) => i === at ? change(r) : r) });
  }
  nameEnd(at: number, end: number, name: string): void {
    this.setRunway(at, r => measured({ ...r, ends: r.ends.map((e, i) => i === end ? { ...e, id: name.trim().toUpperCase() } : e) }));
  }
  width(at: number, value: string): void {
    const n = Number(value);
    this.setRunway(at, r => ({ ...r, widthM: value.trim() !== '' && Number.isFinite(n) ? n : null }));
  }
  dropRunway(at: number): void { this.draft.update(d => d && { ...d, runways: d.runways.filter((_, i) => i !== at) }); }

  // ── Stations ──────────────────────────────────────────────────────────────

  private readStations(icao: string): void {
    this.api.getAllPointsRaw(icao).pipe(takeUntilDestroyed(this.leaving)).subscribe({
      next: l => { if (this.draft()?.icao === icao) this.stations.set(l.points.filter(p => p.isPublic)); },
      error: (e: HttpErrorResponse) => this.note.set({ bad: true, text: reasonOf(e) }),
    });
  }
  describe(field: 'id' | 'name', value: string): void { this.placing.update(p => p && { ...p, [field]: value }); }
  addStation(): void {
    const [p, sheet] = [this.placing(), this.draft()];
    if (!p || !sheet) return;
    this.ask(this.api.createPoint({ ...p, id: p.id.trim(), name: p.name.trim(), enabled: true, influenceRadiusKm: 0, coneHalfAngleDeg: 0, isPublic: true }, sheet.icao), made => {
      this.placing.set(null);
      this.stations.update(all => [...all, made]);
      this.refresh();
    });
  }
  dropStation(id: string): void {
    const icao = this.draft()?.icao;
    if (this.sure() !== `station ${id}`) { this.sure.set(`station ${id}`); return; }
    this.ask(this.api.deletePoint(id, icao), () => { this.stations.update(all => all.filter(s => s.id !== id)); this.refresh(); });
  }
  /** What is known of the airport changes with its stations. */
  private refresh(): void { this.admin.getAirportStates().pipe(takeUntilDestroyed(this.leaving)).subscribe({ next: all => this.all.set(all), error: () => { /* said at the next save */ } }); }

  // ── Published routes ──────────────────────────────────────────────────────

  async loadRoutes(event: Event): Promise<void> {
    const box = event.target as HTMLInputElement, file = box.files?.[0], icao = this.draft()?.icao;
    box.value = '';      // the same file may be chosen again
    if (!file || !icao) return;
    let routes: unknown;
    try { routes = JSON.parse(await file.text()); } catch { this.note.set({ bad: true, text: tr('This file is not JSON.') }); return; }
    this.ask(this.admin.loadRoutes(icao, routes), r => {
      this.note.set({ bad: false, text: `${icao} · ${tr('{0} points and {1} routes loaded.', r.fixes, r.procedures)}` });
      this.refresh();
    });
  }

  // ── Airport by the sea ────────────────────────────────────────────────────

  private showCoast(): void {
    const s = this.state();
    if (!s?.landReturn || this.coast()) return;
    this.admin.getAirportCoast(s.sheet.icao).pipe(takeUntilDestroyed(this.leaving)).subscribe({
      next: c => { if (this.draft()?.icao === s.sheet.icao) { this.coast.set(c); this.fit(); } },
      error: (e: HttpErrorResponse) => this.note.set({ bad: true, text: reasonOf(e) }),
    });
  }
  /** Turned on for the first time, the coast is read before. */
  landReturn(on: boolean): void {
    const now = this.state()?.landReturn;
    if (now) this.keepLandReturn({ ...now, enabled: on });
    else if (on) this.readCoast(() => { const made = this.state()?.landReturn; if (made) this.keepLandReturn({ ...made, enabled: true }); });
  }
  leastAltitude(value: string): void {
    const now = this.state()?.landReturn, ft = value.trim() === '' ? NaN : Number(value);
    if (now && Number.isFinite(ft)) this.keepLandReturn({ ...now, minFt: Math.round(ft) });
  }
  readCoast(then: () => void = () => this.note.set({ bad: false, text: tr('Coast read and saved.') })): void {
    const icao = this.draft()?.icao;
    if (!icao) return;
    this.ask(this.admin.surveyCoast(icao), c => {
      this.coast.set(c); this.fit();
      this.ask(this.admin.getAirportStates(), all => { this.all.set(all); then(); });
    });
  }
  private keepLandReturn(choice: LandReturnChoice): void {
    const icao = this.draft()?.icao;
    if (icao) this.ask(this.admin.saveLandReturn(icao, choice), s => {
      this.all.update(all => (all ?? []).map(a => a.sheet.icao === icao ? s : a));
      this.note.set({ bad: false, text: tr('Saved.') });
    });
  }

  // ── Opening ───────────────────────────────────────────────────────────────

  setOpen(open: boolean): void {
    if (open && !this.hasFlights() && this.sure() !== 'open') { this.sure.set('open'); return; }
    this.draft.update(d => d && { ...d, open });
    this.busy.set(true);
    const sheet = this.draft()!;
    this.admin.saveAirport(sheet).pipe(takeUntilDestroyed(this.leaving)).subscribe({
      next: s => { this.busy.set(false); this.sure.set(null); this.keep(s); this.note.set({ bad: false, text: open ? tr('Open: visitors can choose it now.') : tr('Closed: only administrators see it.') }); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.draft.set({ ...sheet, open: !open }); this.note.set({ bad: true, text: reasonOf(e) }); },
    });
  }
  remove(): void {
    const icao = this.draft()?.icao;
    if (!icao) return;
    if (this.sure() !== 'delete') { this.sure.set('delete'); return; }
    this.ask(this.admin.deleteAirport(icao), () => {
      if (icao === airportCode()) { forgetAirport(); return; }   // the requests of this page name it
      this.draft.set(null); this.code.set(''); this.reload();
    });
  }

  // ── Map ───────────────────────────────────────────────────────────────────

  private openMap(box: HTMLElement): void {
    const ground = getBasemapById(DEFAULT_MAP_SETTINGS.defaultBasemapId)!;
    this.map = L.map(box, { center: [50, 4], zoom: 5, attributionControl: true });
    L.tileLayer(ground.urlTemplate, { maxZoom: ground.maxZoom, attribution: ground.attributionHtml }).addTo(this.map);
    this.drawn.addTo(this.map);
    this.map.on('click', e => this.clicked({ lat: +e.latlng.wrap().lat.toFixed(5), lon: +e.latlng.wrap().lng.toFixed(5) }));
    this.fit();
  }
  private closeMap(): void { this.drawn.remove(); this.map?.remove(); this.map = null; }

  private clicked(at: { lat: number; lon: number }): void {
    const sheet = this.draft();
    if (!sheet || !this.canSave && !this.canStations) return;
    const ends = this.drawing();
    if (this.step() === 1 && ends) {
      if (!ends.length) this.drawing.set([at]);
      else { this.draft.set({ ...sheet, runways: [...sheet.runways, newRunway(ends[0], at)] }); this.drawing.set(null); }
    } else if (this.step() === 2 && this.canStations)
      this.placing.update(p => p ? { ...p, ...at } : { id: nextStation(sheet, this.stations().map(s => s.id)), name: '', ...at });
  }

  /** The runways when they are known, else the surroundings. */
  fit(): void {
    const sheet = this.draft();
    if (!this.map || !sheet) return;
    this.map.invalidateSize();
    const coast = this.step() === 3 ? this.coast() : null;
    if (coast) { this.map.fitBounds([[coast.box[0], coast.box[1]], [coast.box[2], coast.box[3]]]); return; }
    const places = [...sheet.runways.flatMap(r => r.ends), ...(this.step() === 2 ? this.stations() : [])].map(p => L.latLng(p.lat, p.lon));
    if (places.length) this.map.fitBounds(L.latLngBounds(places), { padding: [50, 50], maxZoom: 14 });
    else if (sheet.lat || sheet.lon) this.map.setView([sheet.lat, sheet.lon], 12);
  }

  private draw(): void {
    const sheet = this.draft();
    this.drawn.clearLayers();
    if (!this.map || !sheet) return;
    const pin = (at: L.LatLngExpression, kind: string, text: string, moved?: (to: { lat: number; lon: number }) => void) => {
      const mark = L.marker(at, { draggable: !!moved && this.canSave, keyboard: false, icon: L.divIcon({ className: `ap-pin ap-pin--${kind}`, iconSize: [18, 18] }) });
      const label = document.createElement('span'); label.textContent = text;   // names typed by people
      if (text) mark.bindTooltip(label, { permanent: kind === 'end', direction: 'top', offset: [0, -8] });
      if (moved) mark.on('dragend', () => { const p = mark.getLatLng().wrap(); moved({ lat: +p.lat.toFixed(6), lon: +p.lng.toFixed(6) }); });
      this.drawn.addLayer(mark);
    };
    const coast = this.step() === 3 ? this.coast() : null;
    // Together in one shape: what is in two outlines is water again.
    if (coast) L.polygon([coast.land], { className: 'ap-land', weight: 2, fillOpacity: .25, fillRule: 'evenodd', interactive: false }).addTo(this.drawn);
    if (sheet.lat || sheet.lon) {
      L.circle([sheet.lat, sheet.lon], { radius: sheet.radiusKm * 1000, className: 'ap-radius', fill: false, interactive: false }).addTo(this.drawn);
      pin([sheet.lat, sheet.lon], 'airport', sheet.icao, this.step() === 0 ? to => this.draft.update(d => d && { ...d, ...to }) : undefined);
    }
    sheet.runways.forEach((r, i) => {
      L.polyline(r.ends.map(e => [e.lat, e.lon] as [number, number]), { className: 'ap-runway', weight: 6, interactive: false }).addTo(this.drawn);
      if (this.step() === 1) r.ends.forEach((e, n) => pin([e.lat, e.lon], 'end', e.id, to => this.setRunway(i, x => measured(x, x.ends.map((y, k) => k === n ? to : y)))));
    });
    for (const p of this.drawing() ?? []) pin([p.lat, p.lon], 'end', '');
    for (const s of this.stations()) pin([s.lat, s.lon], 'station', `${s.id} · ${s.name}`);
    const p = this.placing();
    if (p) pin([p.lat, p.lon], 'new', p.id, to => this.placing.update(x => x && { ...x, ...to }));
  }
}

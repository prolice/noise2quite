import { fromServer } from '../shared/server-texts';
import { DatePipe, DecimalPipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Subscription, catchError, concatMap, from, map, of } from 'rxjs';
import { AuthService } from '../../../core/auth/auth.service';
import { HistoryDay, HistoryTrack } from '../../../core/models/history.models';
import { DEFAULT_SETTINGS, Listening, PrivateStation, Station, StationTrial, StationZone } from '../../../core/models/station.models';
import { AdminService } from '../../../core/services/admin.service';
import { aeroOf } from '../../../core/airport/aero-of-sheet';
import { AirportService } from '../../../core/services/airport.service';
import { ApiService } from '../../../core/services/api.service';
import { ThemeService } from '../../../core/theme.service';
import { LocalFrame } from '../../map/three-d/local-frame';
import { Flown, KNOBS, KnobKey, PRESETS, PassDot, comparePasses, flownOf, heardBy, knobOf, listeningOf, nextId, sameListening, sameZone, signed } from './station-figures';
import { RunwayStrip, Suggestion, ZONES, follows, placeOf, suggestionFor, zoneName, zoneOf } from './station-zone';
import type { StationScene } from './station-scene';
import { locale, TextPipe, tr, colon } from '../../../core/i18n/i18n';
import { AdminBarComponent } from '../shared/admin-bar.component';

const PLOT = { w: 700, h: 210, left: 38, right: 12, top: 12, bottom: 26 };
/** A station that loses this share of its passes is probably not meant to have these settings. */
const TOO_MANY_LOST = 0.3;

/** Settings of the stations, public or private: seen in 3D over the real flights of a day, computed by the server, then saved. */
@Component({
  selector: 'app-admin-stations',
  standalone: true,
  imports: [AdminBarComponent, DatePipe, DecimalPipe, RouterLink, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './stations.component.html',
  styleUrls: ['../_admin-shared.scss', '../nights/nights.component.scss', './stations.component.scss'],
  host: { '[attr.data-look]': 'theme.theme()' },
})
export class AdminStationsComponent {
  private readonly admin = inject(AdminService);
  private readonly api   = inject(ApiService);
  private readonly http  = inject(HttpClient);
  readonly theme   = inject(ThemeService);
  readonly canSave = inject(AuthService).hasPermission('Feature.ManagePublicVnp');
  readonly knobs = KNOBS; readonly presets = PRESETS; readonly signed = signed; readonly colon = colon; readonly knobOf = knobOf; readonly zones = ZONES; readonly zoneName = zoneName; readonly plot = PLOT;

  // ── Two lists, handled in the same way ────────────────────────────────────
  readonly kind     = signal<'public' | 'private'>('public');
  readonly open     = signal<Station[]>([]);
  readonly hidden   = signal<PrivateStation[]>([]);
  readonly stations = computed(() => this.kind() === 'public' ? this.open() : this.hidden().map(p => p.point));
  private readonly owners = computed(() => new Map(this.hidden().map(p => [p.point.id, p.owner])));
  ownerOf(id: string): string { return this.owners().get(id) ?? ''; }
  nameOf(id: string): string { const s = this.stations().find(x => x.id === id); return s ? this.signOf(s) : id; }
  /** The id of a private station says nothing. */
  signOf(s: Station): string { return this.owners().has(s.id) ? s.name : s.id; }
  readonly days     = signal<HistoryDay[]>([]);
  readonly timezone = signal('UTC');
  readonly error    = signal('');
  readonly answer   = signal<{ text: string; bad: boolean } | null>(null);

  // ── What is tried ─────────────────────────────────────────────────────────
  readonly id      = signal<string | null>(null);
  readonly station = computed(() => this.stations().find(s => s.id === this.id()) ?? null);
  readonly present = computed(() => { const s = this.station(); return s && listeningOf(s); });
  readonly tried   = signal<Listening | null>(null);
  readonly changed = computed(() => { const [a, b] = [this.present(), this.tried()]; return !!a && !!b && !(sameListening(a, b) && sameZone(a, b)); });
  readonly date    = signal('');
  readonly preset  = computed(() => PRESETS.find(p => p.angle === this.tried()?.coneHalfAngleDeg) ?? null);

  // ── Zone ──────────────────────────────────────────────────────────────────
  private readonly runways = signal<RunwayStrip[]>([]);
  /** Null while the runways are not known. */
  readonly place     = computed(() => { const s = this.station(); return s && placeOf(s.lat, s.lon, this.runways()); });
  readonly autoZone  = computed(() => { const p = this.place(); return p && zoneOf(p); });
  readonly zone      = computed(() => this.tried()?.settings.zone ?? this.autoZone());
  readonly zoneHint  = computed(() => ZONES.find(z => z.id === this.zone())?.hint ?? '');
  readonly suggested = computed(() => { const [z, t] = [this.zone(), this.tried()], s = z && suggestionFor(z); return s && t ? { ...s, followed: follows(s, t) } : null; });
  setZone(zone: string): void { this.setOnly({ zone: (zone || null) as StationZone | null }); }
  accept(s: Suggestion): void { this.change(t => ({ ...t, settings: { ...t.settings, ...s.settings } })); this.run(); }

  private readonly airport = inject(AirportService);
  private stripsOfSheet = (): RunwayStrip[] => (aeroOf(this.airport.active())?.runways ?? []).map(r => ({ id: r.id, pavement: r.pavement! }));
  /** When the ground of a station is not known: that of the others. */
  private readonly groundM = computed(() => Math.max(0, ...this.stations().map(s => s.groundM ?? 0)));

  // ── Flights ───────────────────────────────────────────────────────────────
  private readonly tracks = signal<HistoryTrack[]>([]);
  readonly flying  = signal(false);
  readonly flown   = computed<Flown[]>(() => {
    const s = this.station();
    if (!s) return [];
    const frame = new LocalFrame(s.lat, s.lon);
    return this.tracks().map(t => flownOf(t, frame, s.groundM ?? this.groundM())).filter(f => f !== null).sort((a, b) => a.startUtc - b.startUtc);
  });
  readonly crossing = computed(() => {
    const [now, tried, flights] = [this.present(), this.tried(), this.flown()];
    return now && tried ? { now: heardBy(flights, now), tried: heardBy(flights, tried), all: flights.length } : null;
  });
  readonly leaving = signal<Flown | null>(null);

  // ── Result of the server ──────────────────────────────────────────────────
  readonly trial     = signal<StationTrial | null>(null);
  readonly computing = signal(false);
  readonly trialError = signal('');
  readonly figures   = computed(() => {
    const t = this.trial();
    if (!t) return [];
    const loudest = (p: { lmax_dB: number }[]) => p.length ? Math.max(...p.map(x => x.lmax_dB)) : null;
    const row = (name: string, now: number | null, tried: number | null) => ({ name, now, tried, delta: now !== null && tried !== null ? tried - now : null });
    return [
      row(tr('Day'), t.now.day.leq_dB, t.tried.day.leq_dB), row(tr('Evening'), t.now.evening.leq_dB, t.tried.evening.leq_dB),
      row(tr('Night'), t.now.night.leq_dB, t.tried.night.leq_dB), row(tr('Loudest pass'), loudest(t.now.passes), loudest(t.tried.passes)),
    ];
  });
  readonly dots  = computed(() => { const t = this.trial(); return t ? comparePasses(t.now.passes, t.tried.passes) : []; });
  readonly tally = computed(() => ({ gained: this.dots().filter(d => d.state === 'gained').length, lost: this.dots().filter(d => d.state === 'lost').length }));
  readonly hovered = signal<(PassDot & { x: number; y: number }) | null>(null);
  readonly chart = computed(() => {
    const day = this.days().find(d => d.date === this.date()), dots = this.dots();
    if (!day || !dots.length) return null;
    const levels = dots.map(d => d.tried ?? d.now!), low = Math.floor((Math.min(...levels) - 2) / 10) * 10, high = Math.ceil((Math.max(...levels) + 1) / 10) * 10;
    const x = (utc: number) => PLOT.left + (utc - day.fromUtc) / (day.toUtc - day.fromUtc) * (PLOT.w - PLOT.left - PLOT.right);
    const y = (v: number) => PLOT.h - PLOT.bottom - (v - low) / (high - low) * (PLOT.h - PLOT.top - PLOT.bottom);
    return {
      dots: dots.map(d => ({ ...d, x: x(d.utc), y: y(d.tried ?? d.now!) })),
      ys: Array.from({ length: (high - low) / 10 + 1 }, (_, i) => low + i * 10).map(v => ({ v, at: y(v) })),
      xs: [0, 4, 8, 12, 16, 20, 24].map(h => ({ v: `${h}:00`, at: PLOT.left + h / 24 * (PLOT.w - PLOT.left - PLOT.right) })),
    };
  });

  // ── Every station ─────────────────────────────────────────────────────────
  readonly all      = signal(new Map<string, StationTrial | 'failed'>());
  readonly trying   = signal(false);
  readonly targets  = signal(new Set<string>());
  readonly rows     = computed(() => this.stations().map(s => {
    const found = this.all().get(s.id), t = found && found !== 'failed' ? found : null;
    const lost = t && t.now.passCount >= 10 ? 1 - t.tried.passCount / t.now.passCount : 0;
    return {
      s, trial: t, failed: found === 'failed', chosen: this.targets().has(s.id), warn: lost >= TOO_MANY_LOST ? Math.round(lost * 100) : 0,
      delta: t && t.now.lden_dB !== null && t.tried.lden_dB !== null ? t.tried.lden_dB - t.now.lden_dB : null,
      same: !!this.tried() && sameListening(listeningOf(s), this.tried()!) && (s.id !== this.id() || sameZone(listeningOf(s), this.tried()!)),
      own: KNOBS.filter(k => s.settings[k.key] != null && s.settings[k.key] !== DEFAULT_SETTINGS[k.key]).map(k => `${k.label.toLowerCase()} ${s.settings[k.key]} ${k.unit}`).join(', '),
    };
  }));
  readonly widest   = computed(() => Math.max(1, ...this.rows().map(r => Math.abs(r.delta ?? 0))));
  /** Those chosen whose settings really change. */
  readonly toSave   = computed(() => this.rows().filter(r => r.chosen && !r.same).map(r => r.s.id));
  readonly warned   = computed(() => this.rows().filter(r => r.chosen && r.warn).map(r => this.signOf(r.s)));
  readonly sure     = signal(false);
  readonly saving   = signal(false);

  // ── Private stations ──────────────────────────────────────────────────────
  readonly publishing = signal<{ from: string; id: string; name: string } | null>(null);

  // ── Scene ─────────────────────────────────────────────────────────────────
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');
  private readonly scene = signal<StationScene | null>(null);
  readonly noScene = signal(false);

  private gone = false;
  private trialAsked: Subscription | null = null;
  private allAsked: Subscription | null = null;
  private tracksAsked: Subscription | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => { this.gone = true; this.scene()?.stop(); for (const s of [this.trialAsked, this.allAsked, this.tracksAsked]) s?.unsubscribe(); });
    this.load();
    if (this.canSave) this.loadPrivate();
    this.api.getHistoryDays().subscribe({
      next: d => {
        const past = d.days.filter(x => x.tracks > 0).sort((a, b) => b.date.localeCompare(a.date));
        this.http.get<{ runways?: RunwayStrip[] }>(`aero/${d.airport.toLowerCase()}.json`).subscribe({ next: a => this.runways.set(a.runways ?? []), error: () => this.runways.set(this.stripsOfSheet()) });
        this.timezone.set(d.timezone); this.days.set(past);
        if (past.length) this.setDate(past[0].date);
      },
      error: () => this.trialError.set(tr('The past days could not be loaded: the simulation needs them.')),
    });

    effect(() => { const el = this.stage()?.nativeElement; if (el) untracked(() => void this.openScene(el)); });
    effect(() => { const [scene, s] = [this.scene(), this.station()]; if (scene && s) scene.place(s, untracked(() => [...this.open(), ...(this.kind() === 'private' ? this.stations() : [])].map(x => ({ ...x, name: this.signOf(x) })))); });
    effect(() => { const [scene, flights] = [this.scene(), this.flown()]; scene?.fly(flights); });
    effect(() => { const [scene, now, tried] = [this.scene(), this.present(), this.tried()]; if (scene && now && tried) scene.listen(now, tried); });
  }

  private async openScene(el: HTMLElement): Promise<void> {
    try {
      const { StationScene } = await import('./station-scene');
      if (this.gone) return;
      this.scene.set(new StationScene(el, matchMedia('(prefers-reduced-motion: reduce)').matches, id => this.choose(id), f => { if (this.leaving() !== f) this.leaving.set(f); }));
    } catch { this.noScene.set(true); }   // no WebGL: the figures do not need it
  }

  load(): void {
    this.admin.getStations().subscribe({
      next: all => {
        const shown = sorted(all);
        this.open.set(shown); this.error.set('');
        if (!this.id() && shown.length) this.choose(shown[0].id);
      },
      error: () => this.error.set(tr('The stations could not be loaded.')),
    });
  }
  private loadPrivate(): void { this.admin.getPrivateStations().subscribe({ next: p => { this.hidden.set(p); if (!p.length) this.show('public'); }, error: () => this.error.set(tr('The private stations could not be loaded.')) }); }

  // ── Choosing ──────────────────────────────────────────────────────────────
  show(kind: 'public' | 'private'): void {
    if (this.kind() === kind) return;
    const first = kind === 'public' ? this.open()[0] : this.hidden()[0]?.point;
    if (first) this.choose(first.id);
  }
  choose(id: string): void {
    const own = this.hidden().find(p => p.point.id === id)?.point, s = own ?? this.open().find(x => x.id === id);
    if (!s) return;
    const kind = own ? 'private' : 'public';
    if (kind !== this.kind()) { this.kind.set(kind); this.forgetAll(); this.publishing.set(null); }
    const keep = this.changed();           // the settings being tried follow from one station to the next
    this.id.set(id);
    // Not the zone: it belongs to one place.
    if (!keep) this.tried.set(listeningOf(s)); else this.tried.update(t => t && { ...t, settings: { ...t.settings, zone: s.settings.zone ?? null } });
    this.targets.set(new Set([id])); this.sure.set(false);
    this.run();
  }
  setDate(date: string): void {
    const day = this.days().find(d => d.date === date);
    if (!day) return;
    this.date.set(date); this.forgetAll();
    this.tracksAsked?.unsubscribe();
    this.tracks.set([]); this.flying.set(true);
    this.tracksAsked = this.api.getHistoryTracks(day.fromUtc, day.toUtc).subscribe({
      next:  t => { this.tracks.set(t.tracks.filter(x => x.kind !== 'Overflight' || x.minHeightM < 6000)); this.flying.set(false); },
      error: () => { this.flying.set(false); this.trialError.set(tr('The flights of this day could not be loaded.')); },
    });
    this.run();
  }

  /** While a slider moves: the scene follows, the server waits. */
  setCone(angle: number): void { this.change(t => ({ ...t, coneHalfAngleDeg: angle })); }
  setLength(km: number): void { this.change(t => ({ ...t, influenceRadiusKm: km })); }
  setKnob(key: KnobKey, value: number): void {
    // The landings follow the others again when they are given the same value.
    this.change(t => ({ ...t, settings: { ...t.settings, [key]: key === 'softGroundLandingPercent' && value === t.settings.softGroundPercent ? null : value } }));
  }
  /** Something that changes no level: what was computed stays. */
  private setOnly(part: Partial<Listening['settings']>): void { this.tried.update(t => t && { ...t, settings: { ...t.settings, ...part } }); this.sure.set(false); this.answer.set(null); }
  back(): void { const p = this.present(); if (p) { this.change(() => ({ ...p, settings: { ...p.settings } })); this.run(); } }
  private change(to: (t: Listening) => Listening): void {
    const t = this.tried();
    if (!t) return;
    this.tried.set(to(t)); this.sure.set(false); this.answer.set(null); this.forgetAll();
  }
  private forgetAll(): void { this.allAsked?.unsubscribe(); this.trying.set(false); if (this.all().size) this.all.set(new Map()); }

  private reload(): void {
    if (this.kind() === 'private') this.loadPrivate(); else this.load();
    this.run();
  }

  // ── Asking the server ─────────────────────────────────────────────────────
  run(): void {
    const [id, date, tried] = [this.id(), this.date(), this.tried()];
    this.trialAsked?.unsubscribe();
    if (!id || !date || !tried) return;
    this.computing.set(true); this.trialError.set(''); this.hovered.set(null);
    this.trialAsked = this.admin.tryStation(id, date, tried).subscribe({
      next:  t => { this.trial.set(t); this.computing.set(false); },
      error: e => { this.trial.set(null); this.computing.set(false); this.trialError.set(fromServer(e?.error?.detail) ?? tr('The server could not compute this day.')); },
    });
  }
  /** One after the other: the server is small. */
  runAll(): void {
    const [date, tried] = [this.date(), this.tried()];
    if (!date || !tried || this.trying()) return;
    this.trying.set(true); this.all.set(new Map());
    this.allAsked = from(this.stations()).pipe(
      concatMap(s => this.admin.tryStation(s.id, date, tried).pipe(catchError(() => of('failed' as const)), map(t => [s.id, t] as const))),
    ).subscribe({ next: ([id, t]) => this.all.update(m => new Map(m).set(id, t)), complete: () => this.trying.set(false) });
  }

  // ── Saving ────────────────────────────────────────────────────────────────
  toggle(id: string): void { this.targets.update(t => { const n = new Set(t); if (!n.delete(id)) n.add(id); return n; }); this.sure.set(false); }
  toggleAll(): void { this.targets.set(this.targets().size === this.stations().length ? new Set() : new Set(this.stations().map(s => s.id))); this.sure.set(false); }
  save(): void {
    const [ids, tried] = [this.toSave(), this.tried()];
    if (!ids.length || !tried || this.saving()) return;
    if (!this.sure()) { this.sure.set(true); return; }
    this.saving.set(true);
    this.admin.setStations(ids, tried, this.id()).subscribe({
      next: () => {
        this.saving.set(false); this.sure.set(false); this.forgetAll(); this.reload();
        const one = this.stations().find(s => s.id === ids[0]);
        this.answer.set({ bad: false, text: tr('Saved for {0}.{1}', ids.length === 1 && one ? this.signOf(one) : tr('{0} stations', ids.length), this.kind() === 'public' ? ` ${tr('The past days will be computed again by the next night run.')}` : '') });
      },
      error: e => { this.saving.set(false); this.sure.set(false); this.answer.set({ bad: true, text: fromServer(e?.error?.detail) ?? tr('The settings could not be saved.') }); },
    });
  }

  // ── Private stations ──────────────────────────────────────────────────────
  startPublishing(s: Station): void { this.answer.set(null); this.publishing.set({ from: s.id, id: nextId(this.open().map(s => s.id)), name: s.name }); }
  editPublishing(part: { id?: string; name?: string }): void { this.publishing.update(p => p && { ...p, ...part }); }
  publish(): void {
    const p = this.publishing();
    if (!p || this.saving()) return;
    this.saving.set(true);
    this.admin.publishStation(p.from, { id: p.id.trim(), name: p.name.trim() }).subscribe({
      next: () => {
        this.saving.set(false); this.publishing.set(null); this.published(p.from, p.id.trim());
        this.answer.set({ bad: false, text: tr('{0} is now public. Its past days will be computed by the next night run.', p.id) });
      },
      error: e => { this.saving.set(false); this.answer.set({ bad: true, text: fromServer(e?.error?.detail) ?? tr('The station could not be made public.') }); },
    });
  }

  /** It has left one list for the other: it is shown there. */
  private published(from: string, id: string): void {
    this.admin.getStations().subscribe(all => {
      this.open.set(sorted(all)); this.hidden.update(h => h.filter(p => p.point.id !== from));
      this.choose(id);
      this.loadPrivate();
    });
  }

  /** Rounded to 10 m: a runway end is not known better. */
  readonly passWords = { both: tr('kept'), gained: tr('gained'), lost: tr('lost') };
  metres(v: number): string { return `${(Math.round(v / 10) * 10).toLocaleString(locale())} m`; }
  time(utc: number): string { return new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', timeZone: this.timezone() }).format(utc * 1000); }
  value(e: Event): number { return +(e.target as HTMLInputElement).value; }
  text(e: Event): string { return (e.target as HTMLInputElement).value; }
}

const sorted = (all: Station[]): Station[] => all.filter(s => s.enabled).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));

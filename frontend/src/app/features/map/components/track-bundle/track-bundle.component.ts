import { DecimalPipe } from '@angular/common';
import { AeroLayersService } from '../../aero/aero-layers.service';
import { RouterLink } from '@angular/router';
import {
  ApplicationRef, ChangeDetectionStrategy, Component, ComponentRef, ElementRef, EnvironmentInjector, OnDestroy, OnInit,
  computed, createComponent, effect, inject, input, output, signal, untracked,
} from '@angular/core';
import * as L from 'leaflet';
import { HistoryTrack } from '../../../../core/models/history.models';
import { airportTime } from '../../services/airport-time';
import { InterpolatedAircraft } from '../../services/aircraft-interpolation.service';
import { MapWindowsService } from '../../services/map-windows';
import { keepPopupFitted } from '../../services/popup-fit';
import { ALTITUDE_BANDS, TrackBundleLayer } from '../../services/track-bundle-layer';
import { PASSAGES, ROUTE_VERDICTS, ROUTE_VERDICT_KINDS, PASSAGE_KINDS, TrackHistoryService } from '../../services/track-history.service';
import { TrackSelectionService } from '../../services/track-selection.service';
import { RulerWindow } from '../ruler-window/ruler-window.component';
import { TrackTip } from '../../services/track-tip';
import { closestTime, stateAt } from '../../services/replay.service';
import { AircraftPopupComponent } from '../aircraft-popup/aircraft-popup.component';
import { PeriodPickerComponent } from '../period-picker/period-picker.component';
import { HelpComponent } from '../../../../core/help/help.component';
import { TextPipe, tr } from '../../../../core/i18n/i18n';

/** Most flights listed when several pass at the same place. */
const MAX_CHOICES = 8;

/** Every flight of a past day on the map, with its period, its filters and its list. */
@Component({
  selector: 'app-track-bundle',
  standalone: true,
  imports: [PeriodPickerComponent, HelpComponent, TextPipe, RouterLink, DecimalPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './track-bundle.component.html',
  styleUrl: './track-bundle.component.scss',
})
export class TrackBundleComponent implements OnInit, OnDestroy {
  readonly map       = input.required<L.Map>();
  /** Day asked by the address of the page. */
  readonly date      = input<string | null>(null);
  readonly dateShown = output<string>();
  readonly signIn    = output<void>();
  /** This flight must be played again. */
  readonly replay    = output<HistoryTrack>();

  readonly windows  = inject(MapWindowsService);
  readonly history  = inject(TrackHistoryService);
  private readonly aero = inject(AeroLayersService);
  readonly selection = inject(TrackSelectionService);
  private readonly ruler = inject(RulerWindow);
  private readonly appRef   = inject(ApplicationRef);
  private readonly injector = inject(EnvironmentInjector);
  private readonly host     = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly passages = PASSAGES;
  readonly verdicts = ROUTE_VERDICTS;
  readonly verdictKinds = ROUTE_VERDICT_KINDS;
  readonly kinds    = PASSAGE_KINDS;
  readonly bands    = ALTITUDE_BANDS;

  readonly collapsed  = signal(false);
  readonly pickerOpen = signal(false);
  readonly counts = computed(() => {
    const counts: Partial<Record<string, number>> = {};
    for (const t of this.history.tracks()) counts[t.kind] = (counts[t.kind] ?? 0) + 1;
    return counts;
  });
  readonly list = computed(() => [...this.history.shown()].reverse());
  readonly gapsText = computed(() => this.history.gaps()
    .map(g => `${this.time(g.fromUtc)}–${this.time(g.toUtc)}`).join(', '));

  private layer?: TrackBundleLayer;
  /** The layer exists: what was computed before it is drawn. */
  private readonly drawn = signal(false);
  private tip?: TrackTip;
  private readonly hovered = signal<string | null>(null);
  private popup?: L.Popup;
  private popupRef?: ComponentRef<AircraftPopupComponent>;
  private chooser?: L.Popup;
  private clickedAt: L.LatLng | null = null;
  private frame = 0;

  constructor() {
    effect(() => {
      const selected = this.history.selected();
      this.history.checks();   // coloured by verdict: drawn again when the verdicts arrive
      this.layer?.draw(this.history.shown(), this.history.colourBy(), selected !== null || (this.selection.kept().size > 0 && !this.selection.onlyKept()),
        this.selection.kept(), id => this.history.verdictColour(id));
    });
    effect(() => {
      const id = this.hovered();
      // The one under the mouse first: it is the one that a click opens.
      const track = this.history.shown().find(t => t.id === id) ?? this.history.selected();
      this.layer?.highlight(track, this.history.colourBy(), id => this.history.verdictColour(id));
    });
    effect(() => {
      const track = this.history.selected();
      untracked(() => {
        if (track) this.history.weatherAt.set(track.startUtc);
        this.showPopup(track);
      });
    });
    effect(() => { const corridors = this.aero.corridors(); untracked(() => this.history.corridors.set(corridors)); });
    effect(() => {
      const points = this.history.deviations(), zone = this.history.timezone(), corridors = this.aero.corridors(); this.drawn();
      untracked(() => this.layer?.mark(points, zone, route => corridors.find(c => c.id === route)));
    });
    effect(() => {
      const points = this.history.returns(), zone = this.history.timezone(); this.drawn();
      untracked(() => this.layer?.markReturns(points, zone, (id, at) => this.select(id, at)));
    });
    effect(() => { const p = this.history.period(); if (p) untracked(() => this.dateShown.emit(p.date)); });
  }

  ngOnInit(): void {
    const host = this.host.nativeElement;
    L.DomEvent.disableClickPropagation(host);
    L.DomEvent.disableScrollPropagation(host);
    this.collapsed.set(this.map().getSize().x <= 640);

    this.layer = new TrackBundleLayer(this.map());
    this.drawn.set(true);
    this.tip   = new TrackTip(this.map().getContainer());
    this.map().on('click', this.onMapClick).on('mousemove', this.onMouseMove).on('mouseout', this.onMouseOut).on('contextmenu', this.onMenu);
    this.history.open(this.date());
  }

  ngOnDestroy(): void {
    cancelAnimationFrame(this.frame);
    this.map().off('click', this.onMapClick).off('mousemove', this.onMouseMove).off('mouseout', this.onMouseOut).off('contextmenu', this.onMenu);
    this.map().getContainer().style.cursor = '';
    this.chooser?.remove();
    this.closePopup();
    this.tip?.remove();
    this.layer?.remove();
    this.history.selectedId.set(null);
  }

  time(utc: number): string { return airportTime(utc, this.history.timezone()); }

  name(t: HistoryTrack): string { return t.callsign?.trim() || t.icao24.toUpperCase(); }

  // ── Selection ──────────────────────────────────────────────────────────────

  select(id: string, at: L.LatLng | null = null): void {
    this.chooser?.remove();
    this.clickedAt = at;
    this.hovered.set(null);
    // The same flight at another place: its window moves there.
    if (at && id === this.history.selectedId()) this.showPopup(this.history.selected());
    this.history.selectedId.set(id);
    if (this.map().getSize().x <= 640) this.collapsed.set(true);   // the panel would hide the flight
  }

  onListClick(e: MouseEvent, id: string): void {
    if (this.selection.picking() || e.ctrlKey || e.metaKey) this.selection.toggleKept(id);
    else this.select(id);
  }

  /** The clicks are for a zone or for the ruler. */
  private busy(): boolean { return !!this.selection.drawing() || this.ruler.measuring(); }

  private readonly onMapClick = (e: L.LeafletMouseEvent) => {
    if (this.busy()) return;
    const ids = this.layer!.at(e.latlng), lit = this.hovered();
    // What is highlighted is what opens. Under a finger nothing is: the user chooses.
    const finger = (e.originalEvent as PointerEvent).pointerType === 'touch';
    const id  = lit && ids.includes(lit) ? lit : !finger || ids.length === 1 ? ids[0] : null;
    if (this.selection.picking() || e.originalEvent.ctrlKey || e.originalEvent.metaKey) {
      if (id ?? ids[0]) this.selection.toggleKept(id ?? ids[0]);
    } else if (id) this.select(id, e.latlng);
    else if (ids.length) this.choose(ids, e.latlng);
  };

  /** Right click: every flight at this place. */
  private readonly onMenu = (e: L.LeafletMouseEvent) => {
    if (this.busy()) return;
    const ids = this.layer!.at(e.latlng);
    if (ids.length) this.choose(ids, e.latlng);
  };

  private readonly onMouseMove = (e: L.LeafletMouseEvent) => {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      if (this.busy()) { this.leave(); this.map().getContainer().style.cursor = ''; return; }
      // Over a crossing point or its window, they speak: not the flights under them.
      if ((e.originalEvent.target as Element | null)?.closest?.('.leaflet-popup, .dev-point')) { this.leave(); return; }
      const ids = this.layer!.at(e.latlng), id = ids[0] ?? null, track = this.history.shown().find(t => t.id === id);
      if (track) this.tip!.show(track, ids.length - 1, this.history.timezone(), e.containerPoint.x, e.containerPoint.y); else this.tip!.hide();
      this.hovered.set(id);
      this.map().getContainer().style.cursor = id ? 'pointer' : '';
    });
  };

  private readonly onMouseOut = () => { cancelAnimationFrame(this.frame); this.leave(); };
  private leave(): void { this.hovered.set(null); this.tip?.hide(); }

  /** Several flights at the same place: asks which one. */
  private choose(ids: string[], at: L.LatLng): void {
    const box = document.createElement('div');
    box.className = 'track-chooser';
    const head = box.appendChild(document.createElement('header'));
    head.appendChild(document.createElement('strong')).textContent = tr('{0} flights here', ids.length);
    const close = head.appendChild(document.createElement('button'));
    close.type = 'button';
    close.textContent = '✕';
    close.setAttribute('aria-label', tr('Close'));
    close.addEventListener('click', () => this.chooser?.remove());
    const list = box.appendChild(document.createElement('div'));
    for (const id of ids.slice(0, MAX_CHOICES)) {
      const t = this.history.shown().find(track => track.id === id)!;
      const passage = PASSAGES[t.kind];
      const button = list.appendChild(document.createElement('button'));
      button.type = 'button';
      button.appendChild(document.createElement('time')).textContent = this.time(t.startUtc);
      button.appendChild(document.createElement('b')).textContent = this.name(t);
      const kind = button.appendChild(document.createElement('span'));
      kind.textContent = `${passage.sign} ${passage.label}`;
      kind.style.color = passage.colour;
      button.addEventListener('click', () => this.select(id, at));
      button.addEventListener('mouseenter', () => this.hovered.set(id));
      button.addEventListener('focus', () => this.hovered.set(id));
    }
    if (ids.length > MAX_CHOICES)
      box.appendChild(document.createElement('small')).textContent = tr('Zoom in to see the others.');
    this.chooser = L.popup({ className: 'aircraft-leaflet-popup', ...this.room(), closeButton: false })
      .setLatLng(at).setContent(box).openOn(this.map());
  }

  // ── Popup of the whole flight ──────────────────────────────────────────────

  private showPopup(track: HistoryTrack | null): void {
    this.closePopup();
    if (!track) return;

    const end = track.points[Math.floor(track.points.length / 2)];
    // Clicked on the map: the window also tells where and when the flight was the closest to that place.
    const utc   = this.clickedAt && closestTime(track, this.clickedAt.lat, this.clickedAt.lng);
    const there = utc ? stateAt(track, utc) : null;
    if (there && this.history.smooth()) there.trackTier = 'smoothInterpolated';
    const box = document.createElement('div');
    const ref = createComponent(AircraftPopupComponent, { environmentInjector: this.injector, hostElement: box });
    ref.instance.aircraft = there ?? asAircraft(track);
    ref.instance.kind     = track.traffic;
    ref.instance.passage  = { track, timezone: this.history.timezone() };
    if (there) {
      ref.instance.setMoment(utc!, this.history.timezone());
      this.history.weatherAt.set(utc!);
    }
    this.layer?.point(there && [there.lat, there.lon]);
    this.appRef.attachView(ref.hostView);
    ref.changeDetectorRef.detectChanges();

    const popup = L.popup({
      maxWidth: 400, minWidth: 0, closeButton: false, className: 'aircraft-leaflet-popup',
      ...this.room(),
    }).setLatLng(there ? [there.lat, there.lon] : this.clickedAt ?? [end[1], end[2]]).setContent(box);
    this.popup    = popup;
    this.popupRef = ref;
    popup.openOn(this.map());

    const stopFitting = keepPopupFitted(popup, box);
    const close = ref.instance.closeRequested.subscribe(() => popup.close());
    close.add(ref.instance.replayRequested.subscribe(() => this.replay.emit(track)));
    popup.on('remove', () => {
      stopFitting();
      close.unsubscribe();
      this.appRef.detachView(ref.hostView);
      ref.destroy();
      if (this.popup !== popup) return;         // replaced by the popup of another flight
      this.popup = this.popupRef = undefined;
      this.layer?.point(null);
      this.history.selectedId.set(null);
    });
  }

  /** Keeps a popup clear of the top bar, the coordinates and this panel. */
  private room(): Pick<L.PopupOptions, 'autoPanPaddingTopLeft' | 'autoPanPaddingBottomRight'> {
    const map  = this.map().getContainer().getBoundingClientRect();
    const wide = map.width > 640;
    // The bar takes one to three rows, and the coordinates can be moved: only count them near the top.
    const ends = ['.topbar', '.coord-hud'].map(c => (document.querySelector(c)?.getBoundingClientRect().bottom ?? 0) - map.top);
    const top  = Math.max(...ends.filter(y => y < map.height / 4), 0) + 10;
    return {
      autoPanPaddingTopLeft:     [wide ? 60 : 10, top],
      autoPanPaddingBottomRight: wide ? [this.host.nativeElement.offsetWidth + 30, 20] : [10, 80],
    };
  }

  private closePopup(): void {
    this.layer?.point(null);
    const popup = this.popup;
    this.popup = this.popupRef = undefined;
    popup?.remove();
  }
}

/** What the popup needs from the live map. The values of one moment stay empty: the flight is whole. */
function asAircraft(t: HistoryTrack): InterpolatedAircraft {
  const [, lat, lon] = t.points[0];
  return {
    icao24: t.icao24, callsign: t.callsign, lat, lon, targetLat: lat, targetLon: lon, heading: 0, baroAltitude: null, velocity: null,
    verticalRate: null, originCountry: null, onGround: false, isNew: false, alpha: 1, trackTier: 'smoothInterpolated', trackQuality: null,
  };
}

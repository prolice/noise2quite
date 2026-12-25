import { ChangeDetectionStrategy, Component, ElementRef, OnDestroy, OnInit, computed, effect, inject, input } from '@angular/core';
import * as L from 'leaflet';
import { HistoryTrack } from '../../../../core/models/history.models';
import { TrackHistoryService } from '../../services/track-history.service';
import { NO_AIRLINE, TrackSelectionService, ZoneShape, airlineOf, typeOf } from '../../services/track-selection.service';
import { ZoneDraw } from '../../services/zone-draw';
import { HelpComponent } from '../../../../core/help/help.component';
import { TextPipe, tr } from '../../../../core/i18n/i18n';

/** Only the codes that are sure: the others show as they are. */
const AIRLINES: Record<string, string> = {
  RYR: 'Ryanair', WZZ: 'Wizz Air', WMT: 'Wizz Air Malta', PGT: 'Pegasus', BEL: 'Brussels Airlines', EZY: 'easyJet', KLM: 'KLM',
  AFR: 'Air France', DLH: 'Lufthansa', BAW: 'British Airways', THY: 'Turkish Airlines', QTR: 'Qatar Airways', UAE: 'Emirates',
};
const HINTS: Record<ZoneShape, string> = {
  rectangle: tr('Drag on the map, or click two opposite corners. Esc to cancel.'),
  square:    tr('Drag on the map, or click two opposite corners. Esc to cancel.'),
  circle:    tr('Drag from the centre of the circle, or click its centre then its edge. Esc to cancel.'),
  polygon:   tr('Click each corner. Close with the first one, a double click or Enter. Backspace: undo. Esc: cancel.'),
};

/** Window that isolates flights: criteria, zones drawn on the map, and flights kept by hand. */
@Component({
  selector: 'app-track-filter',
  standalone: true,
  imports: [HelpComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './track-filter.component.html',
  styleUrl: './track-filter.component.scss',
})
export class TrackFilterComponent implements OnInit, OnDestroy {
  readonly map = input.required<L.Map>();

  readonly history   = inject(TrackHistoryService);
  readonly selection = inject(TrackSelectionService);

  readonly shapes: { shape: ZoneShape; label: string; sign: string }[] = [
    { shape: 'rectangle', label: tr('Rectangle'), sign: '▭' }, { shape: 'square', label: tr('Square'), sign: '□' },
    { shape: 'circle', label: tr('Circle'), sign: '○' }, { shape: 'polygon', label: tr('Free shape'), sign: '⬠' },
  ];
  readonly hint = computed(() => { const d = this.selection.drawing(); return d && HINTS[d]; });
  readonly airlines = computed(() => this.count(airlineOf, this.selection.criteria().airlines)
    .map(a => ({ ...a, label: AIRLINES[a.value] ?? (a.value === NO_AIRLINE ? tr('No airline callsign') : a.value) })));
  readonly types = computed(() => this.count(typeOf, this.selection.criteria().types));
  readonly keptFlights = computed(() => this.history.flights().filter(t => this.selection.kept().has(t.id)));

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private draw?: ZoneDraw;

  constructor() {
    effect(() => this.draw?.show(this.selection.zones()));
    effect(() => { if (!this.selection.drawing()) this.draw?.stop(); });
  }

  ngOnInit(): void {
    // A click in the window is not one on the map below: no corner, no flight.
    L.DomEvent.disableClickPropagation(this.host.nativeElement);
    L.DomEvent.disableScrollPropagation(this.host.nativeElement);
    this.draw = new ZoneDraw(this.map(), (shape, corners) => this.selection.addZone(shape, corners), () => this.selection.drawing.set(null));
    this.draw.show(this.selection.zones());
  }

  ngOnDestroy(): void {
    this.draw?.remove();
    this.selection.drawing.set(null);
    this.selection.picking.set(false);
  }

  start(shape: ZoneShape): void {
    if (this.selection.drawing() === shape) { this.selection.drawing.set(null); return; }
    this.selection.picking.set(false);
    this.selection.drawing.set(shape);
    this.draw!.start(shape);
  }

  pick(): void { this.selection.drawing.set(null); this.selection.picking.update(p => !p); }

  height(key: 'minFt' | 'maxFt', text: string): void {
    const ft = Number.parseFloat(text);
    this.selection.set(key, Number.isFinite(ft) ? ft : null);
  }

  keepShown(): void { this.selection.keepAll(this.history.shown().map(t => t.id)); }

  clearAll(): void { this.selection.clearCriteria(); this.history.query.set(''); }

  name(t: HistoryTrack): string { return t.callsign?.trim() || t.icao24.toUpperCase(); }

  /** Values of the loaded flights, the most frequent first; those asked stay, even on a day without them. */
  private count(of: (t: HistoryTrack) => string, asked: ReadonlySet<string>): { value: string; count: number }[] {
    const counts = new Map([...asked].map(a => [a, 0]));
    for (const t of this.history.tracks()) counts.set(of(t), (counts.get(of(t)) ?? 0) + 1);
    return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  }
}

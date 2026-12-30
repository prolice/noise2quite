import * as L from 'leaflet';
import { tr } from '../../core/i18n/i18n';
import { PlaceAircraft } from '../../core/models/history.models';
import { trafficSvg } from '../map/components/map/traffic-icon';
import { Address } from '../map/three-d/listening-place';
import { momentAt } from './sky-path';

const PANE = 'whichPane';

/** The place and the aircraft of the answer on the map. A click on the map chooses the place, when asked. */
export class PlaceMapLayer {
  private readonly place: L.Marker;
  private readonly ways   = L.layerGroup();
  private readonly planes = new Map<string, L.Marker>();
  private readonly sight: L.Polyline;
  private drawn: readonly PlaceAircraft[] | null = null;
  private chosen: string | null = null;

  constructor(private readonly map: L.Map, private readonly picked: (place: Address) => void, private readonly selected: (id: string) => void) {
    const pane = map.getPane(PANE) ?? map.createPane(PANE);
    pane.style.zIndex = '630';   // above the stations, below the popups
    this.place = L.marker([0, 0], { pane: PANE, interactive: false, keyboard: false, icon: L.divIcon({ className: '', html: '<div class="wa-place"><i></i><i></i><b></b></div>', iconSize: [0, 0] }) });
    this.sight = L.polyline([], { pane: PANE, interactive: false, color: '#b45309', weight: 2, dashArray: '4 6' }).bindTooltip('', { permanent: true, direction: 'center', className: 'wa-distance' });
    this.ways.addTo(map);
  }

  /** The next click on the map gives the place. */
  pick(on: boolean): void {
    this.map.getContainer().classList.toggle('is-picking', on);
    this.map.off('click', this.onClick);
    if (on) this.map.on('click', this.onClick);
  }

  private readonly onClick = (e: L.LeafletMouseEvent) => this.picked({ name: tr('Point on the map'), town: '', lat: +e.latlng.lat.toFixed(4), lon: +e.latlng.lng.toFixed(4) });

  show(place: Address | null, aircraft: readonly PlaceAircraft[], selected: string | null, now: number): void {
    if (!place) { this.place.remove(); this.clear(); return; }
    this.place.setLatLng([place.lat, place.lon]).addTo(this.map);
    if (aircraft !== this.drawn || selected !== this.chosen) this.draw(place, aircraft, selected);

    for (const a of aircraft) {
      const m = momentAt(a.path, now, place.lat, place.lon), best = a.id === selected;
      let plane = this.planes.get(a.id);
      if (!m) { plane?.remove(); this.planes.delete(a.id); if (best) this.sight.remove(); continue; }
      const size = best ? 46 : 30;
      if (!plane) {
        plane = L.marker([m.lat, m.lon], { pane: PANE, interactive: false, keyboard: false, icon: L.divIcon({ className: best ? 'wa-plane wa-plane--best' : 'wa-plane', html: trafficSvg('NarrowBody', 0, false, size), iconSize: [size, size] }) }).addTo(this.map);
        this.planes.set(a.id, plane);
      }
      plane.setLatLng([m.lat, m.lon]);
      const svg = plane.getElement()?.querySelector('svg');
      if (svg) svg.style.transform = `rotate(${m.heading}deg)`;
      if (best) {
        this.sight.setLatLngs([[place.lat, place.lon], [m.lat, m.lon]]).addTo(this.map);
        this.sight.setTooltipContent(m.distance_m < 1000 ? `${Math.round(m.distance_m / 10) * 10} m` : `${(m.distance_m / 1000).toFixed(1)} km`);
      }
    }
  }

  private draw(place: Address, aircraft: readonly PlaceAircraft[], selected: string | null): void {
    const fresh = aircraft !== this.drawn;
    this.clear();
    [this.drawn, this.chosen] = [aircraft, selected];
    for (const a of [...aircraft].sort((x, y) => +(x.id === selected) - +(y.id === selected))) {
      if (a.path.length < 2) continue;
      const best = a.id === selected, line = a.path.map(p => [p[1], p[2]] as L.LatLngTuple);
      if (best) this.ways.addLayer(L.polyline(line, { pane: PANE, color: '#fff', weight: 8, opacity: .9, interactive: false }));
      this.ways.addLayer(L.polyline(line, { pane: PANE, color: best ? '#d97706' : '#1d4ed8', weight: best ? 4 : 2.5, opacity: best ? 1 : .55 }).on('click', () => this.selected(a.id)));
    }
    const best = aircraft.find(a => a.id === selected);
    if (fresh && best?.path.length) {
      // The window stands on the left, often the legend on the right: the drawing goes between them.
      const wide = this.map.getSize().x, left = wide > 900 ? 490 : 30;
      this.map.fitBounds(L.latLngBounds([[place.lat, place.lon], ...best.path.map(p => [p[1], p[2]] as L.LatLngTuple)]), { paddingTopLeft: [left, 80], paddingBottomRight: [wide > 1200 ? 310 : 40, left > 100 ? 60 : 320], maxZoom: 14 });
    }
  }

  private clear(): void {
    this.ways.clearLayers();
    this.sight.remove();
    for (const p of this.planes.values()) p.remove();
    this.planes.clear();
    this.drawn = this.chosen = null;
  }

  remove(): void { this.pick(false); this.clear(); this.place.remove(); this.ways.remove(); }
}

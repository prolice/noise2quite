import { tr } from '../../../core/i18n/i18n';
import * as L from 'leaflet';
import { StationPlace, stationSign } from './station-locator';

interface Box { left: number; top: number; right: number; bottom: number }
/** Room for the rings around the station (px). */
const AROUND = 150;

/** Middle of the widest free part of the map: beside the windows that would cover its centre. */
export function freeSpot(room: Box, windows: Box[]): { x: number; y: number } {
  const middle = { x: (room.left + room.right) / 2, y: (room.top + room.bottom) / 2 };
  const covers = windows.filter(w => w.left < middle.x + AROUND && w.right > middle.x - AROUND && w.top < middle.y + AROUND && w.bottom > middle.y - AROUND);
  if (!covers.length) return middle;
  const left = Math.min(...covers.map(w => w.left)) - room.left, right = room.right - Math.max(...covers.map(w => w.right));
  if (Math.max(left, right) < 160) return middle;   // a phone: nowhere to go
  return { ...middle, x: left > right ? room.left + left / 2 : room.right - right / 2 };
}

/** Flies to a station of the flat map and lights it: spotlight, radar, beam, and its name. */
export class StationBeacon {
  private marker?: L.Marker;
  private before: { center: L.LatLng; zoom: number } | null = null;
  private readonly still = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** @param closed The user has closed it, or it has gone back. */
  constructor(private readonly map: L.Map, private readonly closed: () => void) {
    const pane = map.getPane('stationBeacon') ?? map.createPane('stationBeacon');
    pane.style.zIndex = '640';   // above the markers, below the popups
    pane.style.pointerEvents = 'none';
  }

  show(station: StationPlace, room: Box, windows: Box[]): void {
    this.before ??= { center: this.map.getCenter(), zoom: this.map.getZoom() };
    this.marker?.remove();
    const element = this.build(station);
    this.marker = L.marker([station.lat, station.lon], {
      pane: 'stationBeacon', interactive: false, keyboard: false, icon: L.divIcon({ className: 'stn-beacon-icon', html: element, iconSize: [0, 0] }),
    }).addTo(this.map);

    const spot = freeSpot(room, windows), size = this.map.getSize(), wanted = Math.max(14, Math.min(16, this.map.getZoom()));
    const zoom = [wanted, 14, 15, 16, 17].find(z => !this.covered(station, spot, z)) ?? wanted;
    const center = this.map.unproject(this.map.project([station.lat, station.lon], zoom).add([size.x / 2 - spot.x, size.y / 2 - spot.y]), zoom);
    // Lit once there: nobody sees it during the flight.
    this.map.stop();
    const arrive = () => element.classList.add('is-there');
    if (this.still) { this.map.setView(center, zoom, { animate: false }); arrive(); return; }
    this.map.once('moveend', arrive);
    this.map.flyTo(center, zoom, { duration: 1.4 });
  }

  /** An open popup keeps its size and stays on its aircraft: closer, it leaves the station free. */
  private covered(station: StationPlace, spot: { x: number; y: number }, zoom: number): boolean {
    let covers = false;
    this.map.eachLayer(layer => {
      const at = layer instanceof L.Popup && layer.getLatLng(), box = at && (layer as L.Popup).getElement()?.getBoundingClientRect();
      if (!at || !box) return;
      const page = this.map.getContainer().getBoundingClientRect(), tip = this.map.latLngToContainerPoint(at);
      const goes = this.map.project(at, zoom).subtract(this.map.project([station.lat, station.lon], zoom)).add([spot.x, spot.y]).subtract(tip);
      const left = box.left - page.left + goes.x, top = box.top - page.top + goes.y;
      covers ||= left < spot.x + 70 && left + box.width > spot.x - 70 && top < spot.y + 100 && top + box.height > spot.y - 45;
    });
    return covers;
  }

  /** @param back Also returns to what the map showed before the first station. */
  hide(back = false): void {
    if (!this.marker) return;
    this.marker.remove();
    this.marker = undefined;
    const before = this.before;
    this.before = null;
    if (back && before) { if (this.still) this.map.setView(before.center, before.zoom, { animate: false }); else this.map.flyTo(before.center, before.zoom, { duration: 1.1 }); }
    this.closed();
  }

  private build(station: StationPlace): HTMLElement {
    const box = document.createElement('div');
    box.className = 'stn-beacon';
    box.innerHTML = '<i class="stn-beacon__spot"></i><i class="stn-beacon__sweep"></i><i class="stn-beacon__ring"></i><i class="stn-beacon__ring"></i>'
      + '<i class="stn-beacon__ring"></i><i class="stn-beacon__beam"></i><i class="stn-beacon__lock"></i>';
    const tag = document.createElement('div');
    tag.className = 'stn-beacon__tag';
    tag.setAttribute('role', 'status');
    const { id, name } = stationSign(station);
    const text = document.createElement('span');
    if (id) { const b = document.createElement('b'); b.textContent = id; text.append(b); }
    text.append(name);
    tag.append(text, this.button(tr('↩ Back'), tr('Back to where the map was'), () => this.hide(true)), this.button('✕', tr('Close'), () => this.hide()));
    L.DomEvent.disableClickPropagation(tag);
    box.append(tag);
    return box;
  }

  private button(text: string, title: string, act: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.onclick = act;
    return button;
  }
}

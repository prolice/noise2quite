import { tr } from '../../../core/i18n/i18n';
import * as L from 'leaflet';
import { PinnedPopups } from './pinned-popups';

/** What Nominatim says of a place. Everything here comes from outside: it is written as text, never as HTML. */
export interface FoundPlace { display_name: string; name?: string; address?: Record<string, string | undefined> }

export interface GeocodeResult {
  name:        string;
  center:      L.LatLngExpression;
  bbox:        L.LatLngBoundsExpression;
  properties?: unknown;
}

/** From the most to the least precise: street and number, postcode and town, then the area. */
export function placeLines(place: FoundPlace): [string, string, string] {
  const a = place.address ?? {};
  const street = [a['road'], a['house_number']].filter(Boolean).join(' ');
  const town   = a['city'] ?? a['town'] ?? a['village'] ?? a['municipality'] ?? a['hamlet'];
  const title  = (a['house_number'] ? street : place.name || street) || place.display_name.split(',')[0].trim();
  // Two streets of the same name in one town differ by their hamlet.
  const area   = [a['hamlet'] ?? a['suburb'] ?? a['village'], a['state'], a['country']];
  return [
    title,
    [a['postcode'], town].filter(Boolean).join(' '),
    [...new Set(area)].filter(part => part && part !== town && part !== title).join(' · '),
  ];
}

function line(className: string, text: string): HTMLElement {
  const span = document.createElement('span');
  span.className   = className;
  span.textContent = text;
  return span;
}

/** One line of the list of results. */
export function placeHtml(place: FoundPlace): string {
  const box = document.createElement('span');
  const [title, town, area] = placeLines(place);
  box.append(line('adr__title', title));
  if (town) box.append(line('adr__town', town));
  if (area) box.append(line('adr__area', area));
  return box.innerHTML;
}

export interface PlaceFound { lat: number; lon: number; title: string; town: string }
/** What is said of an address below its name. `resized`: to call when its height changes. `hold`: the window leaves the map for the screen, where it stays when the map moves. */
export type AddressExtra = (place: PlaceFound, resized: () => void, hold: () => void) => { element: HTMLElement; destroy(): void };

/** The address shown on a map: one at a time. */
const shownOn = new WeakMap<L.Map, { close: () => void }>();

/** On a large screen, across from the window of the aircraft, clear of those along the edges. On a small one, where it was. */
function besideAircraft(map: L.Map, own: Element, box: DOMRect): DOMRect {
  const room = map.getContainer().getBoundingClientRect();
  if (room.width < 900) return box;
  const other = [...map.getContainer().querySelectorAll('.leaflet-popup')].find(p => p !== own)?.getBoundingClientRect();
  const edge  = room.width > 1250 ? 300 : 10, toRight = !other || other.left + other.width / 2 <= room.left + room.width / 2;
  return new DOMRect(toRight ? room.right - edge - 330 : room.left + edge + (edge > 10 ? 60 : 0), room.top + 64, box.width, box.height);
}

/** Goes to an address found by the search. */
export function showAddress(map: L.Map, result: GeocodeResult, extra?: AddressExtra): void {
  const place = (result.properties as FoundPlace | undefined)?.display_name ? result.properties as FoundPlace : { display_name: result.name };
  const [title, town, area] = placeLines(place);
  const at   = L.latLng(result.center);
  const card = document.createElement('div');
  card.className = 'adr';

  const head  = document.createElement('div');
  head.className = 'adr__head';
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '✕';
  close.title = tr('Close');
  close.setAttribute('aria-label', tr('Close'));
  head.append(line('adr__pin', '📍'), line('adr__title', title), close);

  const body = document.createElement('div');
  body.className = 'adr__body';
  if (town) body.append(line('adr__town', town));
  if (area) body.append(line('adr__area', area));
  body.append(line('adr__at', `${at.lat.toFixed(5)}, ${at.lng.toFixed(5)}`));
  card.append(head, body);

  const popup = L.popup({ className: 'address-popup', closeButton: false, minWidth: extra ? 290 : 220, maxWidth: 300,
    // It stays while an aircraft is chosen on the map, and the window of an aircraft stays when an address is found.
    autoClose: false, closeOnClick: false,
    // Below the top bar; on a phone, below the windows and the search field too.
    autoPanPaddingTopLeft: [10, map.getSize().x < 700 ? 190 : 58] }).setLatLng(at).setContent(card);
  map.fitBounds(result.bbox, { maxZoom: 17 });
  shownOn.get(map)?.close();   // the one before ends first
  const held = new PinnedPopups(map.getContainer(), '.adr__head');
  let moving = false;
  const hold = () => {
    const box = popup.getElement()?.querySelector('.leaflet-popup-content-wrapper');
    if (!box) return;
    moving = true;
    held.pin('address', { className: 'address-popup', content: card, at: besideAircraft(map, popup.getElement()!, box.getBoundingClientRect()), onClose: ended });
    popup.remove();
    moving = false;
  };
  const more  = extra?.({ lat: at.lat, lon: at.lng, title, town }, () => { if (popup.isOpen()) popup.update(); }, hold);
  const ended = () => { if (moving) return; shownOn.delete(map); more?.destroy(); };
  const shown = { close: () => { if (held.has('address')) held.close('address'); else popup.remove(); } };
  shownOn.set(map, shown);
  close.addEventListener('click', shown.close);
  if (more) card.append(more.element);
  popup.on('remove', ended);
  popup.addTo(map);
}

/** The magnifying glass under the zoom, and its list of results. Gives what opens its field. */
export async function addAddressSearch(map: L.Map, extra?: AddressExtra): Promise<() => void> {
  const { Geocoder, geocoders } = await import('leaflet-control-geocoder');
  const search = new Geocoder({
    defaultMarkGeocode: false,   // it writes a name without address details as HTML
    geocoder:     new geocoders.Nominatim({ htmlTemplate: place => placeHtml(place as unknown as FoundPlace) }),
    placeholder:  tr('Street, number, town…'),
    errorMessage: tr('No address found.'),
    iconLabel:    tr('Search for an address'),
    position:     'topleft',
  });
  search.addTo(map);
  search.on('markgeocode', ({ geocode }) => showAddress(map, geocode, extra));
  return () => (search as unknown as { _expand(): void })._expand();
}

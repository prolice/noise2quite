import { tr } from '../../../core/i18n/i18n';
import * as L from 'leaflet';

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
/** What is said of an address below its name. `resized`: to call when its height changes. */
export type AddressExtra = (place: PlaceFound, resized: () => void) => { element: HTMLElement; destroy(): void };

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
    // Below the top bar; on a phone, below the windows and the search field too.
    autoPanPaddingTopLeft: [10, map.getSize().x < 700 ? 190 : 58] }).setLatLng(at).setContent(card);
  close.addEventListener('click', () => popup.remove());
  map.fitBounds(result.bbox, { maxZoom: 17 });
  map.closePopup();   // the one before ends first
  const more = extra?.({ lat: at.lat, lon: at.lng, title, town }, () => { if (popup.isOpen()) popup.update(); });
  if (more) { card.append(more.element); popup.on('remove', () => more.destroy()); }
  popup.openOn(map);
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

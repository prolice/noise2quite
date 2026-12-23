import * as L from 'leaflet';

export interface GeocodeResult {
  name:   string;
  center: L.LatLngExpression;
  bbox:   L.LatLngBoundsExpression;
}

/** Goes to an address found by the search. Its name comes from outside: it is written as text, never as HTML. */
export function showGeocodeResult(map: L.Map, result: GeocodeResult): void {
  const name = document.createElement('strong');
  name.textContent = result.name;
  map.fitBounds(result.bbox);
  L.popup().setLatLng(result.center).setContent(name).openOn(map);
}

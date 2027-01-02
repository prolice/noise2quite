import { AirportRunway } from '../../../core/models/airport.models';
import { AirportSheet, AirportState } from '../../../core/models/airport-admin.models';
import { locale, tr } from '../../../core/i18n/i18n';
import { NOISE_ZONE_AIRPORTS } from '../../map/services/noise-zones';

const RAD = Math.PI / 180, EARTH_M = 6_371_000;
type Place = { lat: number; lon: number };

export function distanceM(a: Place, b: Place): number {
  const x = (b.lon - a.lon) * RAD * Math.cos((a.lat + b.lat) / 2 * RAD), y = (b.lat - a.lat) * RAD;
  return Math.hypot(x, y) * EARTH_M;
}
export function bearingOf(a: Place, b: Place): number {
  const x = (b.lon - a.lon) * Math.cos((a.lat + b.lat) / 2 * RAD), y = b.lat - a.lat;
  return (Math.atan2(x, y) / RAD + 360) % 360;
}

const rounded = (p: Place): Place => ({ lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6) });
/** 65° → "06" or "07": the map does not know magnetic north, so the name is to be checked. */
export const nameOf = (bearing: number): string => String((Math.round(bearing / 10) + 35) % 36 + 1).padStart(2, '0');

/** Length and bearings follow the two ends. */
export function measured(r: AirportRunway, ends: Place[] = r.ends): AirportRunway {
  const [a, b] = ends.map(rounded), there = +bearingOf(a, b).toFixed(2);
  return {
    ...r, id: `${r.ends[0].id}/${r.ends[1].id}`, lengthM: Math.round(distanceM(a, b)),
    ends: [{ ...r.ends[0], ...a, bearing: there }, { ...r.ends[1], ...b, bearing: +((there + 180) % 360).toFixed(2) }],
  };
}

export function newRunway(a: Place, b: Place): AirportRunway {
  const there = bearingOf(a, b), [one, two] = [nameOf(there), nameOf((there + 180) % 360)];
  return measured({ id: '', lengthM: 0, widthM: null, ends: [{ id: one, ...a, bearing: 0 }, { id: two, ...b, bearing: 0 }] });
}

/** LGG1, LGG2…: the code of the airport, so that no station has the name of one elsewhere. */
export function nextStation(sheet: AirportSheet, taken: string[]): string {
  const code = sheet.iata || sheet.icao;
  for (let n = 1; ; n++) if (!taken.some(t => t.toUpperCase() === `${code}${n}`)) return `${code}${n}`;
}

export const sameSheet = (a: AirportSheet | null, b: AirportSheet | null): boolean => JSON.stringify(a) === JSON.stringify(b);

/** What visitors will find, and what makes the rest appear. */
export interface Shown { what: string; shown: boolean; why: string }
export function shownOf(s: AirportState): Shown[] {
  const flights = s.lastDay !== null;
  const line = (what: string, shown: boolean, yes: string, no: string): Shown => ({ what, shown, why: shown ? yes : no });
  const back = s.landReturn;
  return [
    line(tr('Flights of the past days: replay and tracks'), flights, tr('Saved until {0}.', s.lastDay ?? ''), s.sheet.nightly ? tr('They come after the next night run.') : tr('The recording at night is off.')),
    line(tr('Noise at the stations'), s.stations > 0 && flights, tr('Stations: {0}.', s.stations), s.stations ? tr('It needs the flights.') : tr('Place a station.')),
    line(tr('Runways on the map'), s.knows.runways, tr('Runways: {0}.', s.sheet.runways.length), tr('Read or draw the runways.')),
    line(tr('Landings down to the stand, and departures from it'), s.knows.ground, tr('Stands: {0}.', s.stands ?? 0), tr('Read the ground in OpenStreetMap.')),
    line(tr('Noise forecast'), s.knows.forecast && flights, tr('It starts after some weeks of saved days.'), tr('It needs the ground, a station and the flights.')),
    line(tr('Altitudes given by satellites'), s.knows.satelliteAltitude, tr('The height of the geoid is known.'), tr('Give the height of the geoid.')),
    line(tr('Published routes'), s.routes, tr('For the accounts allowed to see them.'), tr('Load them in the step Optional.')),
    line(tr('Check of the routes flown'), s.routes && s.charts, tr('For the accounts that handed in the charts.'), tr('It needs the routes and the list of the official charts.')),
    // They come with the site, for some airports only: nothing can be done about it here.
    ...(NOISE_ZONE_AIRPORTS.includes(s.sheet.icao) ? [line(tr('Official noise zones on the map'), true, tr('In the menu View of the map.'), '')] : []),
    // Most airports are not by the sea: nothing is said of it then.
    ...(back ? [line(tr('Back over land after going out to sea'), back.enabled && s.routes, tr('{0} ft at least, in the route check.', back.minFt.toLocaleString(locale())), back.enabled ? tr('It needs the published routes.') : tr('This check is off.'))] : []),
  ];
}

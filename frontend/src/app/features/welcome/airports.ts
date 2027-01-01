import { ActiveAirportDto } from '../../core/models/airport.models';

/** What the drawing of an airport needs: its sheet gives it, for any airport. */
export type DrawnAirport = Pick<ActiveAirportDto, 'icao' | 'lat' | 'lon' | 'runways' | 'stations'>;

/** For the drawings of the guide, which explain with a real airport. Runway: AIP Belgium and Luxembourg. Stations: those of the site. */
export const EBCI: DrawnAirport = {
  icao: 'EBCI', lat: 50.4592, lon: 4.4525,
  runways: [{ id: '06/24', lengthM: 3055, ends: [{ id: '06', lat: 50.45685, lon: 4.442492, bearing: 65.47 }, { id: '24', lat: 50.464675, lon: 4.469431, bearing: 245.47 }] }],
  stations: [[50.4475, 4.4147], [50.4463, 4.4239], [50.4521, 4.4147], [50.4421, 4.3916], [50.4472, 4.4013], [50.4801, 4.5208], [50.4438, 4.4103], [50.4874, 4.5468], [50.4903, 4.5637], [50.4244, 4.3273], [50.4381, 4.3518], [50.4246, 4.3571], [50.4096, 4.2765], [50.4109, 4.3160], [50.4311, 4.3142], [50.5045, 4.6115], [50.4632, 4.4804]],
};

const KM_LAT = 111.2;
type Dot = { x: number; y: number };
/** The runways and the stations on a square drawing, north at the top: `km` pixels for a kilometre, the main runway in the middle, or the airport when no runway is known. */
export function drawn(a: DrawnAirport, size = 300, km = 12.5): { runways: [Dot, Dot][]; stations: Dot[] } {
  const main = mainRunway(a), [one, two] = main?.ends ?? [a, a], lat0 = (one.lat + two.lat) / 2, lon0 = (one.lon + two.lon) / 2;
  const kmLon = KM_LAT * Math.cos(lat0 * Math.PI / 180);
  const at = (lat: number, lon: number): Dot => ({ x: size / 2 + (lon - lon0) * kmLon * km, y: size / 2 - (lat - lat0) * KM_LAT * km });
  return { runways: a.runways.map(r => [at(r.ends[0].lat, r.ends[0].lon), at(r.ends[1].lat, r.ends[1].lon)]), stations: a.stations.map(([lat, lon]) => at(lat, lon)) };
}
/** The longest one. */
export const mainRunway = (a: DrawnAirport) => a.runways.length ? a.runways.reduce((x, y) => y.lengthM > x.lengthM ? y : x) : null;

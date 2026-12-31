import { ActiveAirportDto } from '../../core/models/airport.models';

/** What the drawing of an airport needs: its sheet gives it, for any airport. */
export type DrawnAirport = Pick<ActiveAirportDto, 'icao' | 'lat' | 'lon' | 'runways' | 'stations'>;

/** For the drawings of the guide, which explain with a real airport. Runway: AIP Belgium and Luxembourg. Stations: the places of the official sound level meters. */
export const EBCI: DrawnAirport = {
  icao: 'EBCI', lat: 50.4592, lon: 4.4525,
  runways: [{ id: '06/24', lengthM: 3055, ends: [{ id: '06', lat: 50.45685, lon: 4.442492, bearing: 65.47 }, { id: '24', lat: 50.464675, lon: 4.469431, bearing: 245.47 }] }],
  stations: [[50.4479, 4.4158], [50.4460, 4.4229], [50.4524, 4.4157], [50.4423, 4.3926], [50.4470, 4.4005], [50.4799, 4.5196], [50.4441, 4.4112], [50.4867, 4.5463], [50.4904, 4.5624], [50.4236, 4.3274], [50.4385, 4.3521], [50.4247, 4.3577], [50.4098, 4.2772], [50.4106, 4.3151], [50.4315, 4.3149], [50.5053, 4.6112], [50.4632, 4.4791]],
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

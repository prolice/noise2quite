/** The airports a visitor may choose on the welcome page. One for now: the server follows a single airport at a time. */
export interface WelcomeAirport {
  icao: string; iata: string; name: string; city: string; country: string;
  runway: { id: string; lengthM: number; ends: readonly { id: string; lat: number; lon: number; bearing: number }[] };
  /** Where its stations stand: latitude, longitude. */
  stations: readonly (readonly [number, number])[];
}

/** Runway: AIP Belgium and Luxembourg (public/aero/ebci.json). Stations: the places of the official sound level meters (virtual_noise_points_ebci.json). */
export const EBCI: WelcomeAirport = {
  icao: 'EBCI', iata: 'CRL', name: 'Brussels South Charleroi Airport', city: 'Charleroi', country: 'BE',
  runway: { id: '06/24', lengthM: 3055, ends: [{ id: '06', lat: 50.45685, lon: 4.442492, bearing: 65.47 }, { id: '24', lat: 50.464675, lon: 4.469431, bearing: 245.47 }] },
  stations: [[50.4479, 4.4158], [50.4460, 4.4229], [50.4524, 4.4157], [50.4423, 4.3926], [50.4470, 4.4005], [50.4799, 4.5196], [50.4441, 4.4112], [50.4867, 4.5463], [50.4904, 4.5624], [50.4236, 4.3274], [50.4385, 4.3521], [50.4247, 4.3577], [50.4098, 4.2772], [50.4106, 4.3151], [50.4315, 4.3149], [50.5053, 4.6112], [50.4632, 4.4791]],
};
export const AIRPORTS: readonly WelcomeAirport[] = [EBCI];

/** Kilometres of a degree at the latitude of Belgium. */
const KM_LAT = 111.2, KM_LON = 70.8;
/** The runway and the stations on a square drawing, north at the top: `km` pixels for a kilometre, the runway in the middle. */
export function drawn(a: WelcomeAirport, size = 300, km = 12.5): { ends: { x: number; y: number }[]; stations: { x: number; y: number }[] } {
  const [one, two] = a.runway.ends, lat0 = (one.lat + two.lat) / 2, lon0 = (one.lon + two.lon) / 2;
  const at = (lat: number, lon: number) => ({ x: size / 2 + (lon - lon0) * KM_LON * km, y: size / 2 - (lat - lat0) * KM_LAT * km });
  return { ends: a.runway.ends.map(e => at(e.lat, e.lon)), stations: a.stations.map(([lat, lon]) => at(lat, lon)) };
}

import { PublicAeroData, Runway } from '../models/aero.models';
import { ActiveAirportDto } from '../models/airport.models';

/** What the layers of the map show of an airport without a file of its own (public/aero): the runways of its sheet. */
export function aeroOf(airport: ActiveAirportDto): PublicAeroData | null {
  const runways = airport.runways.filter(r => r.ends.length === 2).map<Runway>(r => {
    const [a, b] = r.ends;
    return {
      id: r.id, lengthM: r.lengthM, widthM: r.widthM ?? undefined, pavement: [[a.lat, a.lon], [b.lat, b.lon]],
      ends: [{ ...a, elevationFt: a.elevationFt ?? undefined }, { ...b, elevationFt: b.elevationFt ?? undefined }],
    };
  });
  return runways.length ? {
    icao: airport.icao, airac: '', runways, navaids: [], airspaces: [], credit: 'OpenStreetMap',
    sources: [{ id: 'osm', name: 'OpenStreetMap', url: 'https://www.openstreetmap.org/copyright', licence: 'ODbL 1.0' }],
  } : null;
}

export const runwaySize = (r: Runway): string => r.widthM ? `${r.lengthM} × ${r.widthM} m` : `${r.lengthM} m`;

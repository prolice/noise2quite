import { bearingDeg, haversineM } from '../../../core/geo/geo';
import { figure, tr } from '../../../core/i18n/i18n';

const SECTORS = [tr('north'), tr('north-east'), tr('east'), tr('south-east'), tr('south'), tr('south-west'), tr('west'), tr('north-west')];
const M_PER_NM = 1852;

/** "850 m", then "3.42 km". */
export const distanceText = (m: number): string => m < 999.5 ? `${figure(Math.round(m))} m` : `${figure(m / 1000, m < 99_950 ? 2 : 0)} km`;
export const nauticalText = (m: number): string => `${figure(m / M_PER_NM, 2)} NM`;
/** "45° north-east". */
export const directionText = (deg: number): string => `${figure(Math.round(deg) % 360)}° ${SECTORS[Math.round(deg / 45) % 8]}`;

export interface Sight {
  /** Along the ground. */
  ground_m: number;
  /** Where to look: 0 is north. */
  bearing_deg: number;
  /** Above the place, and what follows from it. Null when a height is not known. */
  up: { height_m: number; direct_m: number; angle_deg: number } | null;
}

/** An aircraft seen from a place. `altitude_m` and `ground_m` are above the sea. */
export function sightOf(place: { lat: number; lon: number }, aircraft: { lat: number; lon: number }, altitude_m: number | null, ground_m: number | null): Sight {
  const along = haversineM(place.lat, place.lon, aircraft.lat, aircraft.lon);
  const height = altitude_m === null || ground_m === null ? null : Math.max(0, altitude_m - ground_m);   // on the ground, a runway may be lower than the address
  return {
    ground_m: along, bearing_deg: bearingDeg(place.lat, place.lon, aircraft.lat, aircraft.lon),
    up: height === null ? null : { height_m: height, direct_m: Math.hypot(along, height), angle_deg: Math.atan2(height, along) * 180 / Math.PI },
  };
}

import type { SkySpecification } from 'maplibre-gl';
import { LOOKS, Look } from './basemap-3d';

const RAD = Math.PI / 180;

/** Where the sun is, within half a degree: enough for its light. Degrees, the azimuth from the north. */
export function sunAt(utc: number, lat: number, lon: number): { altitude: number; azimuth: number } {
  const days = utc / 86400 - 10957.5;   // since noon on 1 January 2000
  const anomaly = (357.529 + 0.98560028 * days) * RAD, mean = 280.459 + 0.98564736 * days;
  const along = (mean + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * RAD, tilt = 23.439 * RAD;
  const right = Math.atan2(Math.cos(tilt) * Math.sin(along), Math.cos(along)), decline = Math.asin(Math.sin(tilt) * Math.sin(along));
  const hour  = (280.46062 + 360.98564737 * days + lon) * RAD - right, north = lat * RAD;
  const altitude = Math.asin(Math.sin(north) * Math.sin(decline) + Math.cos(north) * Math.cos(decline) * Math.cos(hour));
  const azimuth  = Math.atan2(-Math.sin(hour), Math.tan(decline) * Math.cos(north) - Math.sin(north) * Math.cos(hour));
  return { altitude: altitude / RAD, azimuth: (azimuth / RAD + 360) % 360 };
}

/** Steps between two lights: at each one, the whole landscape is painted again. */
const STEPS = 8;

/** From 0 (day) to 1 (dusk) and 2 (night). */
export function darkness(altitude: number): number {
  const d = altitude >= 8 ? 0 : altitude >= -1 ? (8 - altitude) / 9 : altitude >= -3 ? 1 : altitude >= -11 ? 1 + (-3 - altitude) / 8 : 2;
  return Math.round(d * STEPS) / STEPS;
}

export function lookOf(dark: number): Look {
  return dark <= 1 ? mix(LOOKS.day, LOOKS.dusk, dark) : mix(LOOKS.dusk, LOOKS.night, dark - 1);
}

/** The same landscape under a covered sky (0 to 1), and in the fog. */
export function covered(look: Look, cover: number, fog: number): Look {
  const { sky } = look, grey = Math.max(cover * .75, fog);
  return { ...look, stars: look.stars * (1 - grey), sun: [look.sun[0] * (1 - grey * .6), look.sun[1]], sky: {
    ...sky,
    'sky-color': colour(sky['sky-color'] as string, sky['fog-color'] as string, grey),
    'horizon-color': colour(sky['horizon-color'] as string, sky['fog-color'] as string, grey),
    'fog-ground-blend': (sky['fog-ground-blend'] as number) * (1 - fog * .9),
  } };
}

function colour(a: string, b: string, k: number): string {
  const at = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return '#' + [0, 1, 2].map(i => Math.round(at(a, i) + (at(b, i) - at(a, i)) * k).toString(16).padStart(2, '0')).join('');
}

/** Numbers and colours, one by one. */
export function mix<T extends Look | Look['photos'] | SkySpecification>(a: T, b: T, k: number): T {
  const one = (x: unknown, y: unknown): unknown =>
    typeof x === 'number' ? x + ((y as number) - x) * k
      : typeof x === 'string' ? colour(x, y as string, k)
      : Array.isArray(x) ? x.map((v, i) => one(v, (y as unknown[])[i]))
      : Object.fromEntries(Object.entries(x as object).map(([key, v]) => [key, one(v, (y as Record<string, unknown>)[key])]));
  return k <= 0 ? a : k >= 1 ? b : one(a, b) as T;
}

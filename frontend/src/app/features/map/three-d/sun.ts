import type { SkySpecification } from 'maplibre-gl';
import { LOOKS, Look } from './basemap-3d';

export { darkness, sunAt } from './sun-position';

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

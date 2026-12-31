/** Small geometry on the sphere, for lines that leave a runway. */
const R = 6_371_008.8, RAD = Math.PI / 180;
export const NM = 1852;

/** The runways a route serves: "04L/R" is 04L and 04R, "" is every runway (none is named). */
export function runwaysOf(runway: string): string[] {
  const [first, ...others] = runway.split('/').filter(Boolean);
  return first ? [first, ...others.map(o => /^\d/.test(o) ? o : first.replace(/\D+$/, '') + o)] : [];
}
/** Whether a route is shown when this runway is chosen; null: no choice. */
export const serves = (runway: string, chosen: string | null): boolean => !chosen || !runway || runwaysOf(runway).includes(chosen);

/** The point at this distance and true bearing. */
export function ahead(lat: number, lon: number, bearingDeg: number, metres: number): [number, number] {
  const d = metres / R, b = bearingDeg * RAD, la = lat * RAD;
  const lat2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  const lon2 = lon * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(lat2));
  return [lat2 / RAD, lon2 / RAD];
}

/** True bearing from the first point to the second, 0 to 360. */
export function bearing(a: readonly [number, number], b: readonly [number, number]): number {
  const [la, lb, dl] = [a[0] * RAD, b[0] * RAD, (b[1] - a[1]) * RAD];
  return (Math.atan2(Math.sin(dl) * Math.cos(lb), Math.cos(la) * Math.sin(lb) - Math.sin(la) * Math.cos(lb) * Math.cos(dl)) / RAD + 360) % 360;
}

export function metresBetween(a: readonly [number, number], b: readonly [number, number]): number {
  const [la, lb] = [a[0] * RAD, b[0] * RAD], h = Math.sin((lb - la) / 2) ** 2 + Math.cos(la) * Math.cos(lb) * Math.sin((b[1] - a[1]) * RAD / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** The four corners of a runway, from its two thresholds and its width. */
export function runwayOutline(a: readonly [number, number], b: readonly [number, number], widthM: number): [number, number][] {
  const along = bearing(a, b), half = widthM / 2;
  return [ahead(a[0], a[1], along - 90, half), ahead(b[0], b[1], along - 90, half), ahead(b[0], b[1], along + 90, half), ahead(a[0], a[1], along + 90, half)];
}

/** The beam of a localizer as charts draw it: a long thin arrowhead that ends on the threshold, with its axis. */
export function localizerBeam(threshold: readonly [number, number], runwayBearing: number, lengthM = 10 * NM): { outline: [number, number][]; half: [number, number][]; axis: [number, number][] } {
  const back = runwayBearing + 180, tip: [number, number] = [threshold[0], threshold[1]];
  const left = ahead(tip[0], tip[1], back - 3, lengthM), right = ahead(tip[0], tip[1], back + 3, lengthM), notch = ahead(tip[0], tip[1], back, lengthM * 0.94);
  return { outline: [tip, left, notch, right], half: [tip, right, notch], axis: [tip, ahead(tip[0], tip[1], back, lengthM * 1.15)] };
}

/** Points along a line where an arrow says which way it goes: the middle of each leg long enough. */
export function arrowsAlong(path: readonly [number, number][], minLegM = 4 * NM): { at: [number, number]; bearing: number }[] {
  const arrows: { at: [number, number]; bearing: number }[] = [];
  for (let i = 1; i < path.length; i++) {
    if (metresBetween(path[i - 1], path[i]) < minLegM) continue;
    arrows.push({ at: [(path[i - 1][0] + path[i][0]) / 2, (path[i - 1][1] + path[i][1]) / 2], bearing: bearing(path[i - 1], path[i]) });
  }
  return arrows;
}

/**
 * The same line with its corners rounded, as an aircraft flies them: it turns before the point (fly-by).
 * The curve starts at most three nautical miles before the corner, and never further than a third of a leg.
 */
export function rounded(path: readonly [number, number][], maxM = 3 * NM): [number, number][] {
  if (path.length < 3) return path.map(p => [p[0], p[1]]);
  const out: [number, number][] = [[path[0][0], path[0][1]]];
  for (let i = 1; i < path.length - 1; i++) {
    const [a, b, c] = [path[i - 1], path[i], path[i + 1]];
    const before = Math.min(maxM, metresBetween(a, b) / 3), after = Math.min(maxM, metresBetween(b, c) / 3);
    const start = ahead(b[0], b[1], bearing(b, a), before), end = ahead(b[0], b[1], bearing(b, c), after);
    for (let k = 0; k <= 8; k++) {
      const t = k / 8, u = 1 - t;
      out.push([u * u * start[0] + 2 * u * t * b[0] + t * t * end[0], u * u * start[1] + 2 * u * t * b[1] + t * t * end[1]]);
    }
  }
  out.push([path[path.length - 1][0], path[path.length - 1][1]]);
  return out;
}

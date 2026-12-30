import { PlaceAircraft } from '../../core/models/history.models';

type Path = PlaceAircraft['path'];
export interface SkyPoint { x: number; y: number }
export interface Moment { lat: number; lon: number; height_m: number; distance_m: number; elevation: number; heading: number; sky: SkyPoint }

const M_LAT = 111_195;

/** Where a direction is in the disc of the sky, of radius 1: straight up in the middle, the horizon on the edge, the north above. */
export function onSky(east: number, north: number, up: number): SkyPoint {
  const side = Math.hypot(east, north), far = 1 - Math.max(0, Math.atan2(up, side)) / (Math.PI / 2);
  return side ? { x: far * east / side, y: -far * north / side } : { x: 0, y: 0 };
}

/** The aircraft at a time, seen from the place. Null before and after the part of its flight that is known. */
export function momentAt(path: Path, utc: number, lat: number, lon: number): Moment | null {
  const next = path.findIndex(p => p[0] >= utc);
  if (next < 0 || !path.length || utc < path[0][0]) return null;
  const b = path[Math.max(1, next)] ?? path[next], a = path[Math.max(1, next) - 1];
  const part = b[0] > a[0] ? (utc - a[0]) / (b[0] - a[0]) : 0;
  const at = (i: 1 | 2 | 3) => a[i] + (b[i] - a[i]) * part;
  const mLon = M_LAT * Math.cos(lat * Math.PI / 180);
  const east = (at(2) - lon) * mLon, north = (at(1) - lat) * M_LAT, up = at(3), side = Math.hypot(east, north);
  return {
    lat: at(1), lon: at(2), height_m: up, distance_m: Math.hypot(side, up), elevation: Math.atan2(up, side) * 180 / Math.PI,
    heading: (Math.atan2((b[2] - a[2]) * mLon, (b[1] - a[1]) * M_LAT) * 180 / Math.PI + 360) % 360, sky: onSky(east, north, up),
  };
}

/** Its way through the sky, as the d of a path in a disc of this radius. Points are added between those received: near the middle a straight line is a curve. */
export function skyLine(path: Path, lat: number, lon: number, radius: number): string {
  if (path.length < 2) return '';
  const from = path[0][0], span = path[path.length - 1][0] - from, steps = Math.max(24, path.length * 2);
  return Array.from({ length: steps + 1 }, (_, i) => momentAt(path, from + span * i / steps, lat, lon)).filter(m => m && m.elevation >= 0)
    .map((m, i) => `${i ? 'L' : 'M'}${(m!.sky.x * radius).toFixed(1)} ${(m!.sky.y * radius).toFixed(1)}`).join('');
}

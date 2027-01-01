import * as L from 'leaflet';
import { FlightDensity } from '../../../core/models/density.models';
import { paneOf } from './map-panes';

const EARTH = 6_378_137;
/** Points of the picture per square: smooth, and still quick to make. */
const FINE = 4;
/** Flights a day that start to show. */
const FEW = 0.5;

type Stop = readonly [at: number, r: number, g: number, b: number, opacity: number];
/** From few to many. On a dark map the busiest places are the brightest, on a light one the darkest: always what stands out. */
export const DENSITY_RAMPS: Record<'dark' | 'light', readonly Stop[]> = {
  dark:  [[0, 30, 58, 178, 0], [.15, 37, 70, 200, .2], [.35, 132, 56, 225, .5], [.56, 214, 51, 124, .76], [.75, 249, 115, 22, .88], [.9, 251, 191, 36, .93], [1, 255, 247, 214, .96]],
  light: [[0, 252, 211, 77, 0], [.15, 251, 191, 36, .2], [.35, 249, 115, 22, .48], [.56, 219, 39, 119, .68], [.78, 126, 34, 206, .8], [1, 30, 27, 75, .88]],
};

export function densityColour(t: number, ramp: readonly Stop[]): [number, number, number, number] {
  const v = Math.max(0, Math.min(1, t));
  const i = Math.max(1, ramp.findIndex(s => s[0] >= v)), a = ramp[i - 1], b = ramp[i], f = (v - a[0]) / (b[0] - a[0]);
  return [1, 2, 3, 4].map(k => a[k] + (b[k] - a[k]) * f) as [number, number, number, number];
}

/** Place of a number of flights a day on the scale, 0 to 1. Each step multiplies: from 1 to 10 is as far as from 10 to 100. */
export const densityPlace = (perDay: number, most: number): number => Math.log1p(perDay / FEW) / Math.log1p(most / FEW);

/** Round numbers under the scale of colours. */
export function densityTicks(most: number): number[] {
  const all = [1, 3, 10, 30, 100, 300, 1000].filter(n => n <= most * .97);
  return all.length > 5 ? all.filter(n => `${n}`.startsWith('1')) : all;
}

export interface DensityGrid { width: number; height: number; day: Float32Array; night: Float32Array; most: number }

export async function readDensity(data: FlightDensity): Promise<DensityGrid> {
  const packed = Uint8Array.from(atob(data.cells), c => c.charCodeAt(0));
  const view   = new DataView(await new Response(new Response(packed).body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const size   = data.width * data.height;
  const half   = (from: number) => Float32Array.from({ length: size }, (_, i) => view.getUint16((from + i) * 2, true) / data.days);
  const day    = half(0), night = half(size);
  return { width: data.width, height: data.height, day, night, most: day.reduce((a, b) => Math.max(a, b), 1) };
}

/** Each square with a little of its neighbours: the edge of a square is not the edge of anything in the sky. */
function soften(from: Float32Array, width: number, height: number): Float32Array {
  const pass = (v: Float32Array, step: number, along: (i: number) => number, length: number) => v.map((x, i) => {
    const at = along(i);
    return (x * 2 + (at > 0 ? v[i - step] : x) + (at < length - 1 ? v[i + step] : x)) / 4;
  });
  return pass(pass(from, 1, i => i % width, width), width, i => Math.floor(i / width), height);
}

const lonOf = (x: number) => x / EARTH * 180 / Math.PI;
const latOf = (y: number) => (2 * Math.atan(Math.exp(y / EARTH)) - Math.PI / 2) * 180 / Math.PI;

/** The density as a picture laid on the map, under everything else. Its squares are those of the projection of the map: it only has to be stretched. */
export class DensityLayer {
  private image?: L.ImageOverlay;

  private readonly pane: HTMLElement;

  constructor(private readonly map: L.Map) { this.pane = paneOf(map, 'densityPane'); }

  show(data: FlightDensity, grid: DensityGrid, night: boolean, look: 'dark' | 'light'): void {
    this.map.getContainer().classList.add('has-density');
    // Mixed with the map instead of laid over it: the names of the towns stay readable.
    this.pane.style.mixBlendMode = look === 'dark' ? 'screen' : 'multiply';
    const url = this.picture(data, grid, night ? grid.night : grid.day, DENSITY_RAMPS[look]);
    if (this.image) { this.image.setUrl(url); return; }
    const { x, y, width, height, cellM } = data;
    const bounds: L.LatLngBoundsLiteral = [[latOf(y * cellM), lonOf(x * cellM)], [latOf((y + height) * cellM), lonOf((x + width) * cellM)]];
    this.image = L.imageOverlay(url, bounds, { pane: 'densityPane', interactive: false, className: 'density-picture' }).addTo(this.map);
  }

  remove(): void { this.image?.remove(); this.image = undefined; this.map.getContainer().classList.remove('has-density'); }

  private picture(data: FlightDensity, grid: DensityGrid, perDay: Float32Array, ramp: readonly Stop[]): string {
    const { width: w, height: h } = grid, soft = soften(perDay, w, h).map(v => densityPlace(v, grid.most));
    const canvas = document.createElement('canvas');
    const wide = canvas.width = w * FINE, high = canvas.height = h * FINE;
    const g = canvas.getContext('2d')!, image = g.createImageData(wide, high), out = image.data;
    const colours = Array.from({ length: 513 }, (_, i) => densityColour(i / 512, ramp));
    // Beyond the distance where every flight is recorded, it fades: what is missing must not look quiet.
    const metres = data.cellM * Math.cos(data.lat * Math.PI / 180);
    const midX = EARTH * data.lon * Math.PI / 180 / data.cellM - data.x, midY = EARTH * Math.log(Math.tan(Math.PI / 4 + data.lat * Math.PI / 360)) / data.cellM - data.y;
    const edge = Math.min(w, h) / 2 * metres / 1000;
    for (let py = 0; py < high; py++) {
      const cy = h - (py + .5) / FINE, fy = Math.max(0, Math.min(h - 1, cy - .5)), y0 = Math.min(h - 2, Math.floor(fy)), v = fy - y0;   // the first row is in the south
      for (let px = 0; px < wide; px++) {
        const cx = (px + .5) / FINE, km = Math.hypot(cx - midX, cy - midY) * metres / 1000;
        if (km >= edge) continue;
        const fx = Math.max(0, Math.min(w - 1, cx - .5)), x0 = Math.min(w - 2, Math.floor(fx)), u = fx - x0, i = y0 * w + x0;
        const t = (soft[i] * (1 - u) + soft[i + 1] * u) * (1 - v) + (soft[i + w] * (1 - u) + soft[i + w + 1] * u) * v;
        if (t <= 0) continue;
        const c = colours[Math.round(Math.min(1, t) * 512)], o = (py * wide + px) * 4;
        out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2];
        out[o + 3] = c[3] * 255 * Math.min(1, (edge - km) / Math.max(1, edge - data.knownKm));
      }
    }
    g.putImageData(image, 0, 0);
    return canvas.toDataURL();
  }
}

/** Flights a day near a place. Null outside the squares, or where some flights are not recorded. */
export function densityAt(data: FlightDensity, grid: DensityGrid, at: L.LatLng): { day: number; night: number } | null {
  if (at.distanceTo([data.lat, data.lon]) > data.knownKm * 1000) return null;
  const x = Math.floor(EARTH * at.lng * Math.PI / 180 / data.cellM) - data.x, y = Math.floor(EARTH * Math.log(Math.tan(Math.PI / 4 + at.lat * Math.PI / 360)) / data.cellM) - data.y;
  if (x < 0 || y < 0 || x >= grid.width || y >= grid.height) return null;
  const i = y * grid.width + x;
  return { day: grid.day[i], night: grid.night[i] };
}

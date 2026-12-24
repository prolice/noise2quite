import { BASEMAP_3D } from './basemap-3d';
import { LocalFrame, mercator } from './local-frame';

/** About 24 m between two heights: enough to put things on the ground. */
const ZOOM = 11, SIDE = 512;
/** Side of the square known around the airport (m), and number of cells along it. */
export const GROUND_M = 40_000, GROUND_CELLS = 256;

type Pixels = Uint8ClampedArray;

/** Height of the ground around the airport (m above sea level), from the same pictures as the relief of the map. */
export class Ground {
  private constructor(private readonly heights: Float32Array | null) {}

  /** When the heights could not be read, the map has no relief either: everything is at sea level. */
  static readonly flat = new Ground(null);

  static async load(frame: LocalFrame, read: (url: string) => Promise<Pixels> = readPicture): Promise<Ground> {
    const tiles = new Map<string, Promise<Pixels>>(), n = 2 ** ZOOM, asked: { key: string; at: number }[] = [];
    for (let j = 0; j <= GROUND_CELLS; j++) for (let i = 0; i <= GROUND_CELLS; i++) {
      const [lon, lat] = frame.toLngLat((i / GROUND_CELLS - 0.5) * GROUND_M, (j / GROUND_CELLS - 0.5) * GROUND_M);
      const [u, v] = mercator(lat, lon).map(p => p * n);
      const key = `${Math.floor(u)}/${Math.floor(v)}`;
      if (!tiles.has(key)) tiles.set(key, read(BASEMAP_3D.relief.replace('{z}/{x}/{y}', `${ZOOM}/${key}`)));
      asked.push({ key, at: (Math.floor(v % 1 * SIDE) * SIDE + Math.floor(u % 1 * SIDE)) * 4 });
    }
    const pixels = new Map(await Promise.all([...tiles].map(async ([key, tile]) => [key, await tile] as const)));
    return new Ground(Float32Array.from(asked, ({ key, at }) => {
      const p = pixels.get(key)!;
      return p[at] * 256 + p[at + 1] + p[at + 2] / 256 - 32768;
    }));
  }

  /** `x`, `y`: metres east and north of the airport. */
  at(x: number, y: number): number {
    if (!this.heights) return 0;
    const place = (m: number) => Math.min(GROUND_CELLS - 1e-6, Math.max(0, (m / GROUND_M + 0.5) * GROUND_CELLS));
    const u = place(x), v = place(y), i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
    const h = (p: number, q: number) => this.heights![q * (GROUND_CELLS + 1) + p];
    return (h(i, j) * (1 - a) + h(i + 1, j) * a) * (1 - b) + (h(i, j + 1) * (1 - a) + h(i + 1, j + 1) * a) * b;
  }
}

/** The colours exactly as they are in the file: each one is a part of a height. */
async function readPicture(url: string): Promise<Pixels> {
  const answer = await fetch(url, { credentials: 'omit' });
  if (!answer.ok) throw new Error(`Relief ${answer.status}`);
  const picture = await createImageBitmap(await answer.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const canvas = new OffscreenCanvas(SIDE, SIDE), pen = canvas.getContext('2d', { willReadFrequently: true })!;
  pen.drawImage(picture, 0, 0, SIDE, SIDE);
  picture.close();
  return pen.getImageData(0, 0, SIDE, SIDE).data;
}

/**
 * A picture of a map for a PDF report: the standard map of OpenStreetMap turned to light gray, on which the report
 * draws. Places are [lat, lon].
 */
export interface ReportMap { image: string; width: number; height: number; }
/** zoom: of the tiles. scale: how much they are stretched. x0, y0: the top left corner, in points of the picture counted from the top left of the world. */
export interface MapView { zoom: number; scale: number; x0: number; y0: number; width: number; height: number; }

const TILE = 256;
/** Any page may read these tiles into a picture. */
const TILES = (z: number, x: number, y: number) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
export const MAP_CREDIT = '© OpenStreetMap contributors';

/** A place on the square map of the world, 0 to 1 from the west and from the north. */
export function mercator(lat: number, lon: number): [number, number] {
  const s = Math.sin(lat * Math.PI / 180);
  return [(lon + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
}

/** The view that holds every place with some room around, never closer than a town nor farther than a region. */
export function viewOf(places: readonly [number, number][], width: number, height: number, room = 0.14, closest = 13, farthest = 9): MapView {
  const flat = places.map(([lat, lon]) => mercator(lat, lon)), xs = flat.map(p => p[0]), ys = flat.map(p => p[1]);
  const [west, east, north, south] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const fit = Math.min(Math.log2(width / (Math.max(east - west, 1e-6) * (1 + 2 * room) * TILE)), Math.log2(height / (Math.max(south - north, 1e-6) * (1 + 2 * room) * TILE)));
  // Tiles one step finer than the view are drawn smaller: sharper in print.
  const exact = Math.min(closest, Math.max(farthest, fit)), zoom = Math.ceil(exact), size = TILE * 2 ** exact;
  return { zoom, scale: 2 ** (exact - zoom), x0: (west + east) / 2 * size - width / 2, y0: (north + south) / 2 * size - height / 2, width, height };
}

export function place(view: MapView, lat: number, lon: number): [number, number] {
  const [x, y] = mercator(lat, lon), size = TILE * 2 ** view.zoom * view.scale;
  return [x * size - view.x0, y * size - view.y0];
}

/** The tiles that cover the view, with where each goes. */
export function tilesOf(view: MapView): { z: number; x: number; y: number; left: number; top: number; size: number }[] {
  const size = TILE * view.scale, count = 2 ** view.zoom, tiles = [];
  for (let ty = Math.floor(view.y0 / size); ty * size < view.y0 + view.height; ty++)
    for (let tx = Math.floor(view.x0 / size); tx * size < view.x0 + view.width; tx++)
      if (ty >= 0 && ty < count) tiles.push({ z: view.zoom, x: ((tx % count) + count) % count, y: ty, left: tx * size - view.x0, top: ty * size - view.y0, size });
  return tiles;
}

function tile(url: string, patience = 9000): Promise<HTMLImageElement | null> {
  return new Promise(done => {
    const image = new Image(), timer = setTimeout(() => done(null), patience);
    image.crossOrigin = 'anonymous';
    image.onload = () => { clearTimeout(timer); done(image); };
    image.onerror = () => { clearTimeout(timer); done(null); };
    image.src = url;
  });
}

export interface Sketch {
  c: CanvasRenderingContext2D; view: MapView; width: number; height: number;
  at(p: readonly [number, number]): [number, number];
  /** Starts a path through these places. */
  path(line: readonly (readonly [number, number])[], close?: boolean): void;
  /** Dots with their names; a name that would cover another name or another dot is left out. */
  stations(list: readonly { id: string; lat: number; lon: number }[]): void;
  /** The picture, or null when the browser refuses to give it. */
  done(): ReportMap | null;
}

/** The gray map that holds these places, ready to be drawn on. Null when the browser cannot draw; a plain background when the tiles do not come. */
export async function sketch(places: readonly [number, number][], closest = 13, farthest = 9, width = 900, height = 580): Promise<Sketch | null> {
  if (!places.length) return null;
  const canvas = document.createElement('canvas'), ratio = 2;
  canvas.width = width * ratio; canvas.height = height * ratio;
  const c = canvas.getContext('2d');
  if (!c) return null;
  c.scale(ratio, ratio);
  const view = viewOf(places, width, height, 0.14, closest, farthest), at = (p: readonly [number, number]) => place(view, p[0], p[1]);
  c.fillStyle = '#eef1f4'; c.fillRect(0, 0, width, height);
  const tiles = tilesOf(view), images = await Promise.all(tiles.map(t => tile(TILES(t.z, t.x, t.y))));
  tiles.forEach((t, i) => { if (images[i]) c.drawImage(images[i]!, t.left, t.top, t.size + 0.5, t.size + 0.5); });
  try {
    // Gray and pale, whatever the browser: the map is only there to say where.
    const picture = c.getImageData(0, 0, canvas.width, canvas.height), px = picture.data;
    for (let i = 0; i < px.length; i += 4) px[i] = px[i + 1] = px[i + 2] = 255 - (255 - (0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2])) * 0.62;
    c.putImageData(picture, 0, 0);
  } catch { return null; }
  c.lineJoin = 'round'; c.lineCap = 'round';
  return {
    c, view, width, height, at,
    path(line, close = false) { c.beginPath(); line.forEach((p, i) => { const [x, y] = at(p); if (i) c.lineTo(x, y); else c.moveTo(x, y); }); if (close) c.closePath(); },
    stations(list) {
      c.font = '600 10px sans-serif'; c.textBaseline = 'middle'; c.textAlign = 'left';
      const named: [number, number, number][] = [], dots = list.map(s => place(view, s.lat, s.lon));
      list.forEach((station, i) => {
        const [x, y] = dots[i];
        if (x < -20 || y < -20 || x > width + 20 || y > height + 20) return;
        c.beginPath(); c.arc(x, y, 3.5, 0, 2 * Math.PI); c.fillStyle = '#0f172a'; c.fill(); c.lineWidth = 1.5; c.strokeStyle = '#ffffff'; c.stroke();
        const long = c.measureText(station.id).width;
        if (named.some(([nx, ny, nl]) => Math.abs(ny - y) < 11 && x + 7 < nx + nl + 3 && nx < x + 7 + long + 3)
          || dots.some(([dx, dy]) => Math.abs(dy - y) < 8 && dx > x + 4 && dx < x + 11 + long)) return;
        named.push([x + 7, y, long]);
        c.lineWidth = 3; c.strokeStyle = 'rgba(255, 255, 255, .9)'; c.strokeText(station.id, x + 7, y + 1); c.fillStyle = '#0f172a'; c.fillText(station.id, x + 7, y + 1);
      });
    },
    done() { try { return { image: canvas.toDataURL('image/jpeg', 0.88), width: canvas.width, height: canvas.height }; } catch { return null; } },
  };
}

import { HistoryTrack } from '../../../core/models/history.models';
import { RouteCheckFlight, RouteCorridor } from '../../../core/models/route-check.models';
import { deviationPoints } from '../../map/services/deviation-points';

/** The picture of the deviations of a day on a map, for the PDF report. Places are [lat, lon]. */
export interface MapStay { number: number; line: [number, number][]; entry: [number, number]; exit: [number, number] | null; exact: boolean; }
export interface ReportMapData {
  corridors: { ring: [number, number][]; axis: [number, number][]; departure: boolean }[];
  /** The whole flight of each deviation, drawn thin. */
  tracks: [number, number][][];
  stays: MapStay[];
  stations: { id: string; lat: number; lon: number }[];
}
export interface ReportMap { image: string; width: number; height: number; }
/** zoom: of the tiles. scale: how much they are stretched. x0, y0: the top left corner, in points of the picture counted from the top left of the world. */
export interface MapView { zoom: number; scale: number; x0: number; y0: number; width: number; height: number; }

const TILE = 256;
/** The standard map of OpenStreetMap, which any page may read into a picture. It is turned to light gray so that the tracks stand out. */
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

/**
 * What the picture shows, from the flights read one by one with their positions. A stay outside has the number it has in
 * the table of the report: `numbers` gives it, by flight then by its place among the stays of that flight.
 */
export function mapDataOf(flights: readonly RouteCheckFlight[], numbers: ReadonlyMap<string, number>, corridors: readonly RouteCorridor[],
  stations: ReportMapData['stations']): ReportMapData {
  const tracks: [number, number][][] = [], stays: MapStay[] = [], routes = new Set<string>();
  for (const f of flights) {
    if (!f.track?.length) continue;
    const track = { id: f.id, icao24: f.icao24, callsign: f.callsign, startUtc: f.startUtc, points: f.track.map(p => [p[0] - f.startUtc, p[1], p[2]]) } as unknown as HistoryTrack;
    tracks.push(f.track.map(p => [p[1], p[2]]));
    if (f.route) routes.add(f.route);
    for (const p of deviationPoints([track], new Map([[f.id, f]]), route => corridors.find(c => c.id === route))) {
      const number = numbers.get(p.id);
      if (number !== undefined) stays.push({ number, line: p.line, entry: [p.entry.lat, p.entry.lon], exit: p.exit ? [p.exit.lat, p.exit.lon] : null, exact: p.entry.exact });
    }
  }
  // Routes that follow the same line have the same corridor: each outline once.
  const seen = new Set<string>(), kept = corridors.filter(c => routes.has(c.id)).filter(c => { const key = c.ring.map(p => p.join()).join(' '); return !seen.has(key) && !!seen.add(key); });
  return { corridors: kept.map(c => ({ ring: c.ring, axis: c.axis, departure: c.kind === 'SID' })), tracks, stays: stays.sort((a, b) => b.number - a.number), stations };
}

/** Where to look: the stays outside and the start of each corridor (the airport). */
export function placesOf(data: ReportMapData): [number, number][] {
  return [...data.stays.flatMap(s => [s.entry, ...s.line]), ...data.corridors.map(c => c.axis[0])];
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

/** Draws the picture. Null when there is nothing to show or the browser cannot draw; without its background when the tiles do not come. */
export async function drawReportMap(data: ReportMapData, width = 900, height = 580): Promise<ReportMap | null> {
  const places = placesOf(data);
  if (!data.stays.length || !places.length) return null;
  const canvas = document.createElement('canvas'), ratio = 2;
  canvas.width = width * ratio; canvas.height = height * ratio;
  const c = canvas.getContext('2d');
  if (!c) return null;
  c.scale(ratio, ratio);
  const view = viewOf(places, width, height), at = (p: [number, number]) => place(view, p[0], p[1]);
  const path = (line: readonly [number, number][], close = false) => { c.beginPath(); line.forEach((p, i) => { const [x, y] = at(p); if (i) c.lineTo(x, y); else c.moveTo(x, y); }); if (close) c.closePath(); };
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

  for (const corridor of data.corridors) {
    const colour = corridor.departure ? '15, 118, 110' : '109, 40, 217';
    path(corridor.ring, true); c.fillStyle = `rgba(${colour}, .13)`; c.fill();
    c.setLineDash([7, 5]); c.lineWidth = 1.4; c.strokeStyle = `rgba(${colour}, .9)`; c.stroke(); c.setLineDash([]);
    path(corridor.axis); c.lineWidth = 1.6; c.strokeStyle = `rgba(${colour}, .95)`; c.stroke();
  }
  for (const track of data.tracks) { path(track); c.lineWidth = 1.2; c.strokeStyle = 'rgba(29, 78, 216, .55)'; c.stroke(); }
  for (const stay of data.stays) {
    path(stay.line); c.lineWidth = 6; c.strokeStyle = 'rgba(255, 255, 255, .95)'; c.stroke();
    path(stay.line); c.lineWidth = 3; c.strokeStyle = '#dc2626'; c.stroke();
  }
  c.font = '600 10px sans-serif'; c.textBaseline = 'middle';
  const named: [number, number, number][] = [];
  const dots = data.stations.map(station => place(view, station.lat, station.lon));
  for (const station of data.stations) {
    const [x, y] = place(view, station.lat, station.lon);
    if (x < -20 || y < -20 || x > width + 20 || y > height + 20) continue;
    c.beginPath(); c.arc(x, y, 3.5, 0, 2 * Math.PI); c.fillStyle = '#0f172a'; c.fill(); c.lineWidth = 1.5; c.strokeStyle = '#ffffff'; c.stroke();
    // Stations stand close to each other near the runway: a name that would cover another one is left out.
    const long = c.measureText(station.id).width;
    if (named.some(([nx, ny, nl]) => Math.abs(ny - y) < 11 && x + 7 < nx + nl + 3 && nx < x + 7 + long + 3)
      || dots.some(([dx, dy]) => Math.abs(dy - y) < 8 && dx > x + 4 && dx < x + 11 + long)) continue;
    named.push([x + 7, y, long]);
    c.lineWidth = 3; c.strokeStyle = 'rgba(255, 255, 255, .9)'; c.strokeText(station.id, x + 7, y + 1); c.fillStyle = '#0f172a'; c.fillText(station.id, x + 7, y + 1);
  }
  for (const stay of data.stays) if (stay.exit) {
    const [x, y] = at(stay.exit);
    c.beginPath(); c.arc(x, y, 5, 0, 2 * Math.PI); c.fillStyle = '#ffffff'; c.fill(); c.lineWidth = 2.4; c.strokeStyle = '#dc2626'; c.stroke();
  }
  c.textAlign = 'center';
  for (const stay of data.stays) {
    const [x, y] = at(stay.entry);
    c.beginPath(); c.arc(x, y, 9.5, 0, 2 * Math.PI); c.fillStyle = stay.exact ? '#dc2626' : '#ffffff'; c.fill();
    c.lineWidth = 2.2; c.strokeStyle = stay.exact ? '#ffffff' : '#dc2626'; c.stroke();
    c.font = `700 ${stay.number > 99 ? 8 : 10.5}px sans-serif`; c.fillStyle = stay.exact ? '#ffffff' : '#dc2626'; c.fillText(String(stay.number), x, y + 0.5);
  }
  try { return { image: canvas.toDataURL('image/jpeg', 0.88), width: canvas.width, height: canvas.height }; }
  catch { return null; }
}

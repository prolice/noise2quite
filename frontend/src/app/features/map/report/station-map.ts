import { NoisePass } from '../../../core/models/geo-json.models';
import { HistoryTrack } from '../../../core/models/history.models';
import { ReportMap, Sketch, sketch } from '../../../core/report/map-picture';
import { ReportStation } from './noise-report';

/** The picture of the loudest passes around a station, for its PDF report. Places are [lat, lon]. */
export interface StationMapData {
  station: { id: string; lat: number; lon: number };
  /** Edge of what the station listens to, on the ground. */
  reach: [number, number][];
  others: { id: string; lat: number; lon: number }[];
  passes: DrawnPass[];
}
/** `number`: the rank of the pass in the table. `loudest`: where the aircraft was then. */
export interface DrawnPass { number: number; line: [number, number][]; loudest: [number, number] }

/** Seconds of track drawn on each side of the loudest moment. */
const AROUND_S = 150;

/** Where the aircraft was at this time, between its two nearest positions. Null when the track does not cover it. */
export function placeAt(track: HistoryTrack, utc: number): [number, number] | null {
  const t = utc - track.startUtc, points = track.points;
  if (!points.length || t < points[0][0] - 20 || t > points[points.length - 1][0] + 20) return null;
  let i = points.findIndex(p => p[0] >= t);
  if (i < 0) i = points.length - 1;
  const b = points[i], a = points[Math.max(0, i - 1)], k = b[0] > a[0] ? Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))) : 0;
  return [a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

/** @param ranked The passes of the table, the loudest first. @param tracks What was recorded around each of them. */
export function stationMapData(station: ReportStation, others: StationMapData['others'], ranked: readonly NoisePass[], tracks: readonly HistoryTrack[][]): StationMapData {
  // The cone is given from the vertical: on the ground it is a circle.
  const radiusM = station.lengthKm * 1000 * Math.sin(station.halfAngleDeg * Math.PI / 180), dLat = radiusM / 111_320, dLon = dLat / Math.cos(station.lat * Math.PI / 180);
  const reach = Array.from({ length: 73 }, (_, i): [number, number] => [station.lat + dLat * Math.cos(i * Math.PI / 36), station.lon + dLon * Math.sin(i * Math.PI / 36)]);
  return { station: { id: station.id, lat: station.lat, lon: station.lon }, reach, others: others.filter(o => o.id !== station.id), passes: drawnPasses(ranked, tracks) };
}

/** The piece of track of each pass that has one, numbered as in the table. */
export function drawnPasses(ranked: readonly { icao24: string; loudestUtc: string }[], tracks: readonly HistoryTrack[][]): DrawnPass[] {
  const passes: DrawnPass[] = [];
  ranked.forEach((pass, i) => {
    const utc = Date.parse(pass.loudestUtc) / 1000;
    for (const track of tracks[i] ?? []) {
      const loudest = track.icao24 === pass.icao24 ? placeAt(track, utc) : null;
      if (!loudest) continue;
      const t = utc - track.startUtc, line = track.points.filter(p => Math.abs(p[0] - t) <= AROUND_S).map((p): [number, number] => [p[1], p[2]]);
      passes.push({ number: i + 1, line: line.length > 1 ? line : [loudest], loudest });
      break;
    }
  });
  return passes;
}

/** Where to look: the station, what it listens to, and where the aircraft were at their loudest. */
export const placesOf = (d: StationMapData): [number, number][] => [[d.station.lat, d.station.lon], ...d.reach, ...d.passes.map(p => p.loudest)];

/** "1–4, 7": the numbers of the passes that share a place. */
export function numbersLabel(numbers: readonly number[]): string {
  const sorted = [...numbers].sort((a, b) => a - b), parts: string[] = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(j > i + 1 ? `${sorted[i]}–${sorted[j]}` : sorted.slice(i, j + 1).join(', '));
    i = j + 1;
  }
  return parts.join(', ');
}

export async function drawStationMap(data: StationMapData): Promise<ReportMap | null> {
  const map = await sketch(placesOf(data), 13, 10);
  if (!map) return null;
  const { c, at, path } = map;
  path(data.reach, true); c.fillStyle = 'rgba(30, 58, 138, .07)'; c.fill();
  c.setLineDash([7, 5]); c.lineWidth = 1.5; c.strokeStyle = 'rgba(30, 58, 138, .85)'; c.stroke(); c.setLineDash([]);
  drawTracks(map, data.passes);
  map.stations(data.others);
  const [sx, sy] = at([data.station.lat, data.station.lon]);
  c.beginPath(); c.arc(sx, sy, 8, 0, 2 * Math.PI); c.fillStyle = '#1e3a8a'; c.fill(); c.lineWidth = 2.5; c.strokeStyle = '#ffffff'; c.stroke();
  c.font = '700 12px sans-serif'; c.textAlign = 'left'; c.textBaseline = 'middle';
  c.lineWidth = 4; c.strokeStyle = 'rgba(255, 255, 255, .95)'; c.strokeText(data.station.id, sx + 12, sy + 1); c.fillStyle = '#1e3a8a'; c.fillText(data.station.id, sx + 12, sy + 1);
  drawNumbers(map, data.passes);
  return map.done();
}

export function drawTracks({ c, path }: Sketch, passes: readonly DrawnPass[]): void {
  for (const pass of passes) { path(pass.line); c.lineWidth = 4.5; c.strokeStyle = 'rgba(255, 255, 255, .9)'; c.stroke(); path(pass.line); c.lineWidth = 2; c.strokeStyle = 'rgba(29, 78, 216, .85)'; c.stroke(); }
}

export function drawNumbers({ c, at }: Sketch, passes: readonly DrawnPass[]): void {
  // Aircraft on the same route are loudest at the same place: their numbers share one label, above that place.
  const groups: { x: number; y: number; numbers: number[] }[] = [];
  for (const pass of passes) {
    const [x, y] = at(pass.loudest), near = groups.find(g => Math.hypot(g.x - x, g.y - y) < 16);
    if (near) near.numbers.push(pass.number); else groups.push({ x, y, numbers: [pass.number] });
  }
  c.textAlign = 'center'; c.font = '700 10.5px sans-serif';
  for (const g of groups) {
    const text = numbersLabel(g.numbers), wide = Math.max(18, c.measureText(text).width + 10), top = g.y - 31;
    c.beginPath(); c.moveTo(g.x, g.y); c.lineTo(g.x, top + 16); c.lineWidth = 1.6; c.strokeStyle = '#0f766e'; c.stroke();
    c.beginPath(); c.arc(g.x, g.y, 3.6, 0, 2 * Math.PI); c.fillStyle = '#0f766e'; c.fill(); c.lineWidth = 1.4; c.strokeStyle = '#ffffff'; c.stroke();
    c.beginPath(); c.roundRect(g.x - wide / 2, top, wide, 18, 9); c.fillStyle = '#0f766e'; c.fill(); c.lineWidth = 1.8; c.strokeStyle = '#ffffff'; c.stroke();
    c.fillStyle = '#ffffff'; c.fillText(text, g.x, top + 9.5);
  }
}

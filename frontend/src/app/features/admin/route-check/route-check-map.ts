import { HistoryTrack } from '../../../core/models/history.models';
import { RouteCheckFlight, RouteCorridor } from '../../../core/models/route-check.models';
import { deviationPoints } from '../../map/services/deviation-points';
import { ReportMap, sketch } from '../../../core/report/map-picture';

export { MAP_CREDIT, mercator, place, tilesOf, viewOf } from '../../../core/report/map-picture';
export type { MapView, ReportMap } from '../../../core/report/map-picture';

/** The picture of the deviations of a day on a map, for the PDF report. Places are [lat, lon]. */
export interface MapStay { number: number; line: [number, number][]; entry: [number, number]; exit: [number, number] | null; exact: boolean; }
export interface ReportMapData {
  corridors: { ring: [number, number][]; axis: [number, number][]; departure: boolean }[];
  /** The whole flight of each deviation, drawn thin. */
  tracks: [number, number][][];
  stays: MapStay[];
  stations: { id: string; lat: number; lon: number }[];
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

/** Draws the picture. Null when there is nothing to show or the browser cannot draw; without its background when the tiles do not come. */
export async function drawReportMap(data: ReportMapData): Promise<ReportMap | null> {
  if (!data.stays.length) return null;
  const map = await sketch(placesOf(data));
  if (!map) return null;
  const { c, at, path } = map;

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
  map.stations(data.stations);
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
  return map.done();
}

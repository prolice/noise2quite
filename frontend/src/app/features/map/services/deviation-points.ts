import { HistoryTrack } from '../../../core/models/history.models';
import { RouteCheckFlight, RouteCorridor, RouteCrossing, RouteExcursion } from '../../../core/models/route-check.models';
import { tr } from '../../../core/i18n/i18n';
import { airportClock } from './airport-time';

/** One stay of a flight outside its corridor, placed on the map. */
export interface DeviationPoint {
  id: string;
  track: HistoryTrack;
  check: RouteCheckFlight;
  excursion: RouteExcursion;
  /** Where the flight went through the wall, the floor or the ceiling. */
  entry: RouteCrossing;
  /** Where it came back inside, when it did. */
  exit: RouteCrossing | null;
  /** The flight from the entry to the exit, or to the last position outside. */
  line: [number, number][];
}

/** The stays outside that count, of the flights shown. A day kept before the crossings were computed has none until it is judged again. */
export function deviationPoints(tracks: readonly HistoryTrack[], checks: ReadonlyMap<string, RouteCheckFlight>,
  corridorOf: (route: string) => RouteCorridor | undefined = () => undefined): DeviationPoint[] {
  const points: DeviationPoint[] = [];
  for (const track of tracks) {
    const check = checks.get(track.id);
    if (!check || check.verdict !== 'Deviated') continue;
    check.excursions.forEach((e, i) => {
      if (!e.kept || !e.entry) return;
      // The flight is judged on its positions as they were recorded; the line drawn may be smoothed, a little aside.
      // The point is put on the line that is drawn: where it goes through the wall, or else at its place nearest to the crossing.
      const ring = e.vertical || !check.route ? undefined : corridorOf(check.route)?.ring;
      const entry = onTrack(track, e.entry, ring), exit = e.exit ? onTrack(track, e.exit, ring) : null;
      const from = entry.t, to = exit?.t ?? e.toUtc - track.startUtc;
      const line: [number, number][] = [[entry.lat, entry.lon], ...track.points.filter(p => p[0] > from && p[0] < to).map(p => [p[1], p[2]] as [number, number])];
      if (exit) line.push([exit.lat, exit.lon]);
      points.push({ id: `${track.id}#${i}`, track, check, excursion: e, entry: { ...e.entry, lat: entry.lat, lon: entry.lon },
        exit: e.exit && exit ? { ...e.exit, lat: exit.lat, lon: exit.lon } : null, line });
    });
  }
  return points;
}

/** Around the time of a crossing, the line drawn is searched this far (s). */
const NEAR_S = 45;

/**
 * A crossing put on the line of the flight as it is drawn: where that line cuts the outline of the corridor, the cut nearest
 * to the crossing; without one, the place of the line nearest to the crossing. The crossing itself when the line has no position around its time.
 */
export function onTrack(track: HistoryTrack, c: Pick<RouteCrossing, 'utc' | 'lat' | 'lon'>, ring?: readonly [number, number][]): { lat: number; lon: number; t: number } {
  const at = c.utc - track.startUtc, k = Math.cos(c.lat * Math.PI / 180);
  const far = (lat: number, lon: number) => Math.hypot(lat - c.lat, (lon - c.lon) * k);
  let cut: { lat: number; lon: number; t: number } | null = null, near: { lat: number; lon: number; t: number } | null = null;
  for (let i = 1; i < track.points.length; i++) {
    const a = track.points[i - 1], b = track.points[i];
    if (b[0] < at - NEAR_S || a[0] > at + NEAR_S) continue;
    const dy = b[1] - a[1], dx = (b[2] - a[2]) * k, length = dx * dx + dy * dy;
    const s = length ? Math.min(1, Math.max(0, ((c.lat - a[1]) * dy + (c.lon - a[2]) * k * dx) / length)) : 0;
    const here = { lat: a[1] + s * (b[1] - a[1]), lon: a[2] + s * (b[2] - a[2]), t: a[0] + s * (b[0] - a[0]) };
    if (!near || far(here.lat, here.lon) < far(near.lat, near.lon)) near = here;
    for (let j = 0; ring && j < ring.length; j++) {
      const p = ring[j], q = ring[(j + 1) % ring.length];
      const ry = q[0] - p[0], rx = q[1] - p[1], ty = b[1] - a[1], tx = b[2] - a[2], d = tx * ry - ty * rx;
      if (!d) continue;
      const u = ((p[1] - a[2]) * ry - (p[0] - a[1]) * rx) / d, v = ((p[1] - a[2]) * ty - (p[0] - a[1]) * tx) / d;
      if (u < 0 || u > 1 || v < 0 || v > 1) continue;
      const found = { lat: a[1] + u * ty, lon: a[2] + u * tx, t: a[0] + u * (b[0] - a[0]) };
      if (!cut || far(found.lat, found.lon) < far(cut.lat, cut.lon)) cut = found;
    }
  }
  return cut ?? near ?? { lat: c.lat, lon: c.lon, t: at };
}

/** Which limit of the corridor was gone through: floor, ceiling, or the wall named by the side of the route it stands on. */
export function surfaceOf(e: RouteExcursion): string {
  if (e.vertical) return e.side > 0 ? tr('Ceiling of the corridor') : tr('Floor of the corridor');
  const out = ((e.entry?.outDeg ?? 0) % 360 + 360) % 360;
  return out >= 315 || out < 45 ? tr('North wall of the corridor') : out < 135 ? tr('East wall of the corridor')
    : out < 225 ? tr('South wall of the corridor') : tr('West wall of the corridor');
}

const whole = (value: number) => Math.round(value).toLocaleString('en-US').replace(/,/g, ' ');

/** What is said of a crossing: the limit, the time, then figures with their labels. */
export function deviationFacts(p: DeviationPoint, timezone: string): { surface: string; time: string; figures: [string, string][] } {
  const e = p.excursion, unit = (value: number) => e.vertical ? tr('{0} ft', whole(value)) : tr('{0} NM', value.toFixed(2));
  return {
    surface: surfaceOf(e), time: airportClock(p.entry.utc, timezone),
    figures: [
      [tr('Height above the runway'), tr('{0} ft', whole(p.entry.heightFt))],
      [tr('Distance along the route'), tr('{0} NM', p.entry.alongNm.toFixed(1))],
      [e.vertical ? tr('Allowed gap there') : tr('Half-width of the corridor there'), unit(p.entry.limit)],
      [e.vertical ? (e.side > 0 ? tr('Farthest above the slope') : tr('Farthest under the floor or the slope')) : tr('Farthest from the route'), unit(e.max)],
      [tr('Beyond the limit'), unit(e.over)],
      [tr('Time outside'), tr('{0} s', whole(e.seconds))],
      [tr('Back inside'), p.exit ? airportClock(p.exit.utc, timezone) : tr('not while it was judged')],
    ],
  };
}

const esc = (text: string) => text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const nameOf = (p: DeviationPoint) => p.track.callsign?.trim() || p.track.registration || p.track.icao24;

/** The window of a crossing: what was crossed and when, then the figures as tiles. */
export function deviationHtml(p: DeviationPoint, timezone: string): string {
  const facts = deviationFacts(p, timezone), route = [p.check.route, p.check.runway && tr('runway {0}', p.check.runway)].filter(Boolean).join(' · ');
  return `<article class="dev-pop"><header><span class="dev-pop__sign" aria-hidden="true">▲</span><div><b>${esc(nameOf(p))}</b><small>${esc(route)}</small></div></header>`
    + `<p class="dev-pop__what"><strong>${esc(facts.surface)}</strong><span>${esc(tr('crossed at {0}', facts.time))}</span></p>`
    + `<dl>${facts.figures.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`
    + (p.entry.exact ? '' : `<p class="dev-pop__note">${esc(tr('The first position recorded was already outside: the crossing itself was not recorded.'))}</p>`) + '</article>';
}

/** One line, under the mouse. */
export function deviationTip(p: DeviationPoint, timezone: string): string {
  return `<b>${esc(nameOf(p))}</b> · ${esc(surfaceOf(p.excursion))}<br>${esc(airportClock(p.entry.utc, timezone))} · ${esc(tr('{0} ft', whole(p.entry.heightFt)))} · ${esc(tr('{0} s', whole(p.excursion.seconds)))}`;
}

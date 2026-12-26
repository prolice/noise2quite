import { HistoryTrack } from '../../../core/models/history.models';
import { RouteCheckFlight, RouteCrossing, RouteExcursion } from '../../../core/models/route-check.models';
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
export function deviationPoints(tracks: readonly HistoryTrack[], checks: ReadonlyMap<string, RouteCheckFlight>): DeviationPoint[] {
  const points: DeviationPoint[] = [];
  for (const track of tracks) {
    const check = checks.get(track.id);
    if (!check || check.verdict !== 'Deviated') continue;
    check.excursions.forEach((e, i) => {
      if (!e.kept || !e.entry) return;
      const from = e.entry.utc - track.startUtc, to = (e.exit?.utc ?? e.toUtc) - track.startUtc;
      const line: [number, number][] = [[e.entry.lat, e.entry.lon], ...track.points.filter(p => p[0] > from && p[0] < to).map(p => [p[1], p[2]] as [number, number])];
      if (e.exit) line.push([e.exit.lat, e.exit.lon]);
      points.push({ id: `${track.id}#${i}`, track, check, excursion: e, entry: e.entry, exit: e.exit ?? null, line });
    });
  }
  return points;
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

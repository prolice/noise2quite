import { HistoryTrack } from '../../../core/models/history.models';
import { LandReturn, RouteCheckFlight } from '../../../core/models/route-check.models';
import { figure, locale, tr } from '../../../core/i18n/i18n';
import { levelOf } from '../components/map/aircraft-label';
import { airportClock } from './airport-time';
import { onTrack } from './deviation-points';

const feet = (ft: number) => `${Math.round(ft).toLocaleString(locale())} ft`;

/** Without a pressure altitude, the server compares the one above the sea: both are then the same. */
const aboveSea = (r: LandReturn) => r.altitudeFt === r.seaLevelFt;

/** How a departure that had gone out to sea came back over land, and which altitude that is. */
export function landReturnText(r: LandReturn): string {
  if (r.status === 'Unknown' || r.altitudeFt === null) return tr('Came back over land after {0} NM over the sea, at an altitude that is not known: too few positions near the coast.', figure(r.seaNm, 1));
  const altitude = aboveSea(r) ? tr('{0} above sea level', feet(r.altitudeFt)) : tr('{0} of pressure altitude ({1})', feet(r.altitudeFt), levelOf(r.altitudeFt));
  const text = r.status === 'Below'
    ? tr('Came back over land at {0} after {1} NM over the sea: under the least altitude of {2}.', altitude, figure(r.seaNm, 1), feet(r.limitFt))
    : tr('Came back over land at {0} after {1} NM over the sea: the least altitude of {2} was kept.', altitude, figure(r.seaNm, 1), feet(r.limitFt));
  return aboveSea(r) || r.seaLevelFt === null ? text : `${text} ${tr('That was {0} above sea level.', feet(r.seaLevelFt))}`;
}

/** A sign with each colour: never the colour alone. */
export const RETURN_SIGN: Record<LandReturn['status'], string> = { Above: '✓', Below: '▲', Unknown: '◌' };

/** Where a flight came back over land, on its line as it is drawn. */
export interface ReturnPoint { track: HistoryTrack; back: LandReturn; lat: number; lon: number }

/** The returns of the flights shown, the low ones last: drawn above the others. */
export function returnPoints(tracks: readonly HistoryTrack[], checks: ReadonlyMap<string, RouteCheckFlight>): ReturnPoint[] {
  const points = tracks.flatMap(track => {
    const back = checks.get(track.id)?.landReturn;
    if (!back) return [];
    const { lat, lon } = onTrack(track, back);
    return [{ track, back, lat, lon }];
  });
  return points.sort((a, b) => +(a.back.status === 'Below') - +(b.back.status === 'Below'));
}

const nameOf = (p: ReturnPoint) => p.track.callsign?.trim() || p.track.registration || p.track.icao24;
/** Under the mouse: who and when, then the altitude. */
export function returnTip(p: ReturnPoint, timezone: string): HTMLElement {
  const box = document.createElement('div'), head = document.createElement('b'), text = document.createElement('div');
  head.textContent = `${RETURN_SIGN[p.back.status]} ${nameOf(p)} · ${airportClock(p.back.utc, timezone)}`;
  text.textContent = landReturnText(p.back);
  box.append(head, text);
  return box;
}

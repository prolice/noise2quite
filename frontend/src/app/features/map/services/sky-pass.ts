import { FlightAtPlace, HistoryTrack } from '../../../core/models/history.models';
import { sightOf } from './distance';
import { closestTime, flown, stateAt } from './replay.service';

/** Seconds shown before and after what is heard, and on each side of the closest point when nothing is. */
const AROUND_S = 25, UNHEARD_S = 90;
/** Two points of the track on the dome. A longer pass has wider steps. */
const STEP_S = 2, MAX_STEPS = 400;
/** The dome is looked at from the south and from above, so that north is up, as on the map. */
const TILT = 24 * Math.PI / 180, RAD = Math.PI / 180;

/** The level of this second (Unix seconds), null when the flight is not heard there. */
export function levelAt(heard: FlightAtPlace, utc: number): number | null {
  const second = Math.floor(utc) - heard.startUtc;
  const run = heard.runs.find(r => second >= r.first && second < r.first + r.lp_dB.length);
  return run ? run.lp_dB[second - run.first] : null;
}

export function loudestOf(heard: FlightAtPlace): { level: number; utc: number } | null {
  let top: { level: number; utc: number } | null = null;
  for (const r of heard.runs) r.lp_dB.forEach((level, i) => { if (!top || level > top.level) top = { level, utc: heard.startUtc + r.first + i }; });
  return top;
}

export interface PassPoint { utc: number; bearing: number; angle: number; level: number | null }
/** A flight crossing the sky of a place: from where it starts to be heard until it is not any more. */
export interface SkyPass { from: number; to: number; points: PassPoint[] }

export function passOf(place: { lat: number; lon: number }, flight: HistoryTrack, heard: FlightAtPlace): SkyPass | null {
  const flownPoints = flown(flight), closest = closestTime(flight, place.lat, place.lon);
  if (!flownPoints.length || closest === null) return null;
  const first = flight.startUtc + flownPoints[0][0], last = flight.startUtc + flownPoints[flownPoints.length - 1][0];
  const runs = heard.runs, end = runs.at(-1);
  const from = Math.ceil(Math.max(first, end ? heard.startUtc + runs[0].first - AROUND_S : closest - UNHEARD_S));
  const to   = Math.floor(Math.min(last, end ? heard.startUtc + end.first + end.lp_dB.length + AROUND_S : closest + UNHEARD_S));
  if (to <= from) return null;
  const step = Math.max(STEP_S, Math.ceil((to - from) / MAX_STEPS)), points: PassPoint[] = [];
  for (let utc = from; utc <= to; utc += step) {
    const at = stateAt(flight, utc), sight = at && sightOf(place, at, at.baroAltitude, heard.groundM);
    if (sight?.up) points.push({ utc, bearing: sight.bearing_deg, angle: sight.up.angle_deg, level: levelAt(heard, utc) });
  }
  return { from, to, points };
}

/** A direction on the dome, whose radius is 1 and whose centre, the place, is at 0, 0. Down is positive, as on a screen. */
export function onDome(bearing_deg: number, angle_deg: number): { x: number; y: number } {
  const flat = Math.cos(angle_deg * RAD);
  return {
    x: flat * Math.sin(bearing_deg * RAD),
    y: -(Math.sin(angle_deg * RAD) * Math.cos(TILT) + flat * Math.cos(bearing_deg * RAD) * Math.sin(TILT)),
  };
}

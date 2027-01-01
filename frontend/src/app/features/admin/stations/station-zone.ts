import { Listening, StationSettings, StationZone } from '../../../core/models/station.models';
import { LocalFrame } from '../../map/three-d/local-frame';
import { tr } from '../../../core/i18n/i18n';

/** Of frontend/public/aero/<icao>.json: the two ends of the paved runway, as [lat, lon]. */
export interface RunwayStrip { id: string; pavement: [number, number][] }

/** Where a station is from the nearest runway. */
export interface Place { runway: string; /** Along the axis, beyond the end of the runway (m). 0 beside it. */ along: number; /** Beside the axis (m). */ aside: number }

/** Beside the runway, aircraft are seen a few degrees above the horizon only: the ground takes a lot of their noise. */
const BESIDE = { along: 1000, from: 150, to: 1500 };
const NEAR   = { along: 5000, aside: 1000 };

/** Same names as StationSettings.Zones. */
export const ZONES: { id: StationZone; name: string; hint: string }[] = [
  { id: 'BesideRunway', name: tr('Near, beside the runway'),     hint: tr('Aircraft pass low and to the side: what the ground absorbs counts a lot.') },
  { id: 'NearAxis',     name: tr('Near, on the axis'),           hint: tr('Aircraft pass overhead, landing or just after takeoff.') },
  { id: 'Far',          name: tr('Far, or away from the axis'),  hint: tr('More than 5 km from the runway, or more than 1 km beside its axis.') },
  { id: 'Custom',       name: tr('Custom'),                      hint: tr('Nothing is suggested: the settings are chosen by hand.') },
];
export const zoneName = (id: StationZone): string => ZONES.find(z => z.id === id)!.name;

export function placeOf(lat: number, lon: number, runways: RunwayStrip[]): Place | null {
  const frame = new LocalFrame(lat, lon);
  const places = runways.filter(r => r.pavement?.length === 2).map(r => {
    const [a, b] = r.pavement.map(p => frame.toLocal(p[0], p[1])), dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
    const s = -(a[0] * dx + a[1] * dy) / length;      // the station is the origin of the frame
    return { runway: r.id, along: Math.max(0, -s, s - length), aside: Math.abs(a[0] * dy - a[1] * dx) / length };
  });
  return places.reduce<Place | null>((best, p) => !best || Math.hypot(p.along, p.aside) < Math.hypot(best.along, best.aside) ? p : best, null);
}

export function zoneOf(p: Place): Exclude<StationZone, 'Custom'> {
  if (p.along <= BESIDE.along && p.aside >= BESIDE.from && p.aside <= BESIDE.to) return 'BesideRunway';
  return p.along <= NEAR.along && p.aside <= NEAR.aside ? 'NearAxis' : 'Far';
}

/** Settings for a zone, never applied alone: an administrator accepts them, tries them, then saves. */
export interface Suggestion { settings: Partial<StationSettings>; text: string; why: string }

/**
 * Only what the measures support. Beside the runway: 42 landings at VNT119, then F119 (Ransart) on 26 December 2026 were
 * 1.2 dB lower there than at the stations under the approach, a quarter of the ground attenuation. Elsewhere, the
 * differences found may have a general cause, such as the weather: nothing is suggested.
 */
export function suggestionFor(zone: StationZone): Suggestion | null {
  return zone !== 'BesideRunway' ? null : {
    settings: { softGroundLandingPercent: 75 }, text: tr('75 % soft ground for landings'),
    why: tr('From one station, Ransart, and 42 landings of one day: computed about 1 dB too low there. Departures do not change. Check it against measures when there are some.'),
  };
}

export const follows = (s: Suggestion, l: Listening): boolean =>
  (Object.keys(s.settings) as (keyof StationSettings)[]).every(k => l.settings[k] === s.settings[k]);

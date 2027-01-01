import { NoisePass } from '../../../core/models/geo-json.models';
import { HistoryTrack } from '../../../core/models/history.models';
import { Listening, Station, StationSettings } from '../../../core/models/station.models';
import { LocalFrame } from '../../map/three-d/local-frame';
import { tr, figure } from '../../../core/i18n/i18n';

/** What is drawn around a station (m). */
export const AROUND_M = 14_000;
const STEP_M = 150;

export type KnobKey = Exclude<keyof StationSettings, 'zone'>;
export interface Knob { key: KnobKey; label: string; unit: string; min: number; max: number; step: number; hint: string }
/** Same limits as StationSettings.Error. */
export const KNOBS: Knob[] = [
  { key: 'micHeightM',        label: tr('Microphone height'), unit: 'm',     min: 1.2, max: 30,  step: 0.1, hint: tr('4 m is the height of the EU directive; 1.2 m is ear height.') },
  { key: 'softGroundPercent', label: tr('Soft ground'),       unit: '%',     min: 0,   max: 100, step: 5,   hint: tr('100 % is grass, as in ECAC Doc 29. Lower for concrete or water: low aircraft get louder.') },
  { key: 'softGroundLandingPercent', label: tr('Soft ground, landings'), unit: '%', min: 0, max: 100, step: 5, hint: tr('For the aircraft that do not climb. It follows the setting above until it is moved.') },
  { key: 'correctionDb',      label: tr('Level correction'),  unit: 'dB',    min: -10, max: 10,  step: 0.5, hint: tr('Added to every aircraft, to follow a real microphone at the same place.') },
  { key: 'passLevelDb',       label: tr('Pass from'),         unit: 'dB(A)', min: 35,  max: 80,  step: 1,   hint: tr('A quieter aircraft stays in the Lden, but is not counted as a pass.') },
  { key: 'passSeconds',       label: tr('Shortest pass'),     unit: 's',     min: 1,   max: 60,  step: 1,   hint: tr('An aircraft heard for less time is not counted as a pass.') },
];
export const PRESETS: { name: string; angle: number; hint: string }[] = [
  { name: tr('Overhead'), angle: 30, hint: tr('Only aircraft at 60° or more above the horizon: usual practice of the UK CAA.') },
  { name: tr('ISO view'), angle: 70, hint: tr('From 20° above the horizon: the clear view asked of a real microphone.') },
  { name: tr('Standard'), angle: 80, hint: tr('From 10° above the horizon: the default here, so that low arrivals count.') },
  { name: tr('Open sky'), angle: 90, hint: tr('Down to the horizon: for a station beside the runway.') },
];

/** Value of a setting. The landings have the soft ground of the others when they have none of their own. */
export const knobOf = (s: StationSettings, key: KnobKey): number => s[key] ?? s.softGroundPercent;

export const listeningOf = (s: Station): Listening => ({ coneHalfAngleDeg: s.coneHalfAngleDeg, influenceRadiusKm: s.influenceRadiusKm, settings: { ...s.settings } });
/** Whether two stations hear the same. The zone does not count: it changes no level. */
export const sameListening = (a: Listening, b: Listening): boolean =>
  a.coneHalfAngleDeg === b.coneHalfAngleDeg && a.influenceRadiusKm === b.influenceRadiusKm && KNOBS.every(k => knobOf(a.settings, k.key) === knobOf(b.settings, k.key));
export const sameZone = (a: Listening, b: Listening): boolean => (a.settings.zone ?? null) === (b.settings.zone ?? null);

/** Same rule as ListeningCone.Hears, from where the aircraft is: the server also counts the travel of the sound. */
export function hears(x: number, y: number, z: number, l: Listening): boolean {
  const flat = Math.hypot(x, y), up = z - l.settings.micHeightM;
  return Math.hypot(flat, up) <= l.influenceRadiusKm * 1000 && Math.atan2(up, flat) * 180 / Math.PI >= 90 - l.coneHalfAngleDeg;
}

/** Positions of a flight around a station, close enough to each other to see where it enters the cone. */
export interface Flown { startUtc: number; callsign: string; /** x, y, z (m) and seconds after startUtc. */ at: number[][] }

export function flownOf(track: HistoryTrack, frame: LocalFrame, groundM: number): Flown | null {
  const known = [...track.before, ...track.points, ...track.after].filter(p => p[8] !== null)
    .map(p => [...frame.toLocal(p[1], p[2]), Math.max(0, p[8]! - groundM), p[0]]);
  const at: number[][] = [];
  known.forEach((b, i) => {
    const a = known[i - 1];
    // A segment can cross the cone while both its ends are outside: it is cut in short pieces.
    const parts = a ? Math.min(200, Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / STEP_M))) : 1;
    for (let k = 1; k <= parts; k++) {
      const p = a ? b.map((v, n) => a[n] + (v - a[n]) * k / parts) : b;
      if (Math.hypot(p[0], p[1]) <= AROUND_M) at.push(p);
    }
  });
  return at.length > 1 ? { startUtc: track.startUtc, callsign: track.callsign?.trim() || track.icao24.toUpperCase(), at } : null;
}

export const heardBy = (flights: Flown[], l: Listening): number => flights.filter(f => f.at.some(p => hears(p[0], p[1], p[2], l))).length;

export type PassState = 'both' | 'gained' | 'lost';
export interface PassDot { state: PassState; callsign: string; utc: number; now: number | null; tried: number | null }

/** Passes of the same day with two settings: the same aircraft, loudest at about the same time, is the same pass. */
export function comparePasses(now: NoisePass[], tried: NoisePass[]): PassDot[] {
  const time = (p: NoisePass) => Date.parse(p.loudestUtc) / 1000, left = [...now];
  const dots: PassDot[] = tried.map(t => {
    const i = left.findIndex(n => n.icao24 === t.icao24 && Math.abs(time(n) - time(t)) < 180);
    const same = i < 0 ? null : left.splice(i, 1)[0];
    return { state: same ? 'both' : 'gained', callsign: t.callsign?.trim() || t.icao24.toUpperCase(), utc: time(t), now: same?.lmax_dB ?? null, tried: t.lmax_dB };
  });
  return [...dots, ...left.map(n => ({ state: 'lost' as const, callsign: n.callsign?.trim() || n.icao24.toUpperCase(), utc: time(n), now: n.lmax_dB, tried: null }))]
    .sort((a, b) => a.utc - b.utc);
}

/** The next number after the public stations: VNT120 after VNT119. */
export function nextId(ids: string[]): string {
  const known = ids.map(id => /^([A-Za-z]+)(\d+)$/.exec(id)).filter(m => m !== null);
  if (!known.length) return 'S1';
  const last = known.reduce((a, b) => +b[2] > +a[2] ? b : a);
  return `${last[1]}${+last[2] + 1}`;
}

export const signed = (v: number): string => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${figure(Math.abs(v), 1)}`;

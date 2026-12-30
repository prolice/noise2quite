import { PlaceTrialAircraft } from '../../../core/models/setting.models';
import { KnobText } from '../shared/setting-lab';
import { tr } from '../../../core/i18n/i18n';

export const PLACE_KNOBS: Record<string, KnobText> = {
  defaultMinutes: { group: tr('The question'), label: tr('Minutes proposed'), unit: tr('min'), about: tr('Before and after the time given, when the visitor changes nothing. This is what the trial uses.') },
  maxMinutes:     { group: tr('The question'), label: tr('Minutes at most'), unit: tr('min'), about: tr('The longest that can be asked. Twice that is computed: longer takes more of the server.') },
  passLevelDb:    { group: tr('Heard or not'), label: tr('Heard from'), unit: 'dB(A)', about: tr('Loudest computed level from which an aircraft counts as heard.') },
  passSeconds:    { group: tr('Heard or not'), label: tr('For at least'), unit: 's', about: tr('Shorter than this, it does not count as heard.') },
  perMinuteDb:    { group: tr('Which one first'), label: tr('Cost of a wrong time'), unit: tr('dB/min'), about: tr('People remember a time roughly. Each minute between it and the loudest moment takes this from the level. 0: the loudest is always first.') },
  nearM:          { group: tr('Which one first'), label: tr('Not heard, but near'), unit: 'm', about: tr('An aircraft that was not heard is listed only when it came closer than this.') },
  maxShown:       { group: tr('Which one first'), label: tr('Aircraft listed at most'), about: tr('The others are left out of the answer.') },
  pathSeconds:    { group: tr('Drawing'), label: tr('Flight drawn'), unit: 's', about: tr('Before and after its nearest point, on the map and in the sky.') },
  overheadDeg:    { group: tr('Overhead'), label: tr('Angle above the horizon'), unit: '°', about: tr('Seen at this angle or more, an aircraft is overhead. CAP 1498 of the British authority: 48.5° or 60°.') },
  overheadMaxHeightM: { group: tr('Overhead'), label: tr('Height at most'), unit: 'm', about: tr('Higher, it is not counted. CAP 1498: 7,000 ft, which is 2,134 m.') },
};

/** The view from the side: the place at the bottom left, the distance on the ground to the right, the height above it. Same scale both ways. */
export const VIEW = { w: 900, h: 360, left: 46, bottom: 28, km: 8 };
const scale = (VIEW.w - VIEW.left - 10) / (VIEW.km * 1000);
export const sideX   = (m: number): number => VIEW.left + m * scale;
export const heightY = (m: number): number => VIEW.h - VIEW.bottom - m * scale;
export const TOP_M   = Math.floor((VIEW.h - VIEW.bottom - 6) / scale);

/** What counts as overhead: above the line of sight at this angle, and below this height. */
export function overheadZone(deg: number, maxHeight: number): string {
  const top = Math.min(maxHeight, TOP_M), side = Math.min(VIEW.km * 1000, top / Math.tan(deg * Math.PI / 180));
  return `M${sideX(0)} ${heightY(0)}L${sideX(side).toFixed(1)} ${heightY(top).toFixed(1)}L${sideX(0)} ${heightY(top).toFixed(1)}Z`;
}
/** Closer than this, in a straight line. */
export function nearArc(metres: number): string {
  const steps = Array.from({ length: 41 }, (_, i) => i / 40 * Math.PI / 2).map(a => [metres * Math.cos(a), metres * Math.sin(a)]).filter(([x, y]) => x <= VIEW.km * 1000 && y <= TOP_M);
  return steps.map(([x, y], i) => `${i ? 'L' : 'M'}${sideX(x).toFixed(1)} ${heightY(y).toFixed(1)}`).join('');
}

export interface Ranked { id: string; before: PlaceTrialAircraft | null; after: PlaceTrialAircraft | null; from: number; to: number }
/** Each aircraft with its place in both lists, -1 when it is not there. Those of the new list first. */
export function ranks(before: readonly PlaceTrialAircraft[], after: readonly PlaceTrialAircraft[]): Ranked[] {
  const at = (list: readonly PlaceTrialAircraft[], id: string) => list.findIndex(a => a.id === id);
  return [...new Set([...after, ...before].map(a => a.id))].map(id => { const from = at(before, id), to = at(after, id); return { id, from, to, before: before[from] ?? null, after: after[to] ?? null }; });
}

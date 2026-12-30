import { ForecastDay } from '../../../core/models/forecast.models';
import { SweepPoint, TrialShare } from '../../../core/models/setting.models';
import { KnobText } from '../shared/setting-lab';
import { tr, figure } from '../../../core/i18n/i18n';

export const FORECAST_KNOBS: Record<string, KnobText> = {
  calmBelow:   { group: tr('What is told'), label: tr('Calm below'), unit: tr('aircr.'), about: tr('Fewer aircraft than this in one block: "calm".') },
  busyFrom:    { group: tr('What is told'), label: tr('Busy from'), unit: tr('aircr.'), about: tr('This many or more in one block: "busy". Between the two: "medium".') },
  blockHours:  { group: tr('What is told'), label: tr('Length of a block'), unit: 'h', about: tr('1, 2, 3, 4 or 6 hours. Shorter is more precise and less often right. Change the two limits above with it.') },
  sure:        { group: tr('What is told'), label: tr('Sure enough to name'), percent: true, about: tr('From this chance, one runway direction is named, and "mostly takeoffs" or "mostly landings" is said.') },
  sameWeekday: { group: tr('Usual traffic'), label: tr('Weight of the same weekday'), unit: '×', about: tr('For a Monday, a past Monday counts as much as this many other days.') },
  learnDays:   { group: tr('Usual traffic'), label: tr('Days learned from'), unit: tr('days'), about: tr('Short follows the season; long has seen more winds.') },
  minDays:     { group: tr('Usual traffic'), label: tr('Days needed'), unit: tr('days'), about: tr('With a shorter past, no forecast is shown.') },
  windPull:    { group: tr('Wind and runway'), label: tr('Pull of the wind'), unit: '/kt', about: tr('Supposed before any data: how much each knot of head wind pulls towards a runway direction.') },
  windTrust:   { group: tr('Wind and runway'), label: tr('Weight of that supposition'), about: tr('High: the data hardly changes it. Too low, weeks with the wind on one side only can teach the contrary.') },
  unlikely:    { group: tr('Wind and runway'), label: tr('Direction left aside below'), percent: true, about: tr('A runway direction less likely than this is not needed to make a forecast.') },
  minMoves:    { group: tr('Wind and runway'), label: tr('Movements needed'), unit: tr('mov.'), about: tr('With fewer in one direction, what a station hears of it is "not known".') },
  scoredFrom:  { group: tr('Score and display'), label: tr('Score counted from'), unit: 'h', about: tr('The nights are always calm: counted, they would flatter the score.') },
  shownPast:   { group: tr('Score and display'), label: tr('Past days shown'), unit: tr('days'), about: tr('In the list "Past days" of the forecast.') },
};

/** A share as whole points out of 100. */
export const points = (share: number): number => Math.round(share * 1000) / 10;
export const signed = (n: number): string => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${figure(Math.abs(Math.round(n * 10) / 10))}`;

export const BOX = { w: 460, h: 210, left: 38, right: 10, top: 12, bottom: 30 };
const inside = { w: BOX.w - BOX.left - BOX.right, h: BOX.h - BOX.top - BOX.bottom };
export const xOf = (part: number): number => BOX.left + part * inside.w;
/** Share, 0 at the bottom, 1 at the top. */
export const yOf = (share: number): number => BOX.top + (1 - share) * inside.h;

/** Chance of a runway direction for each wind, as the d of a line. */
export const curveLine = (curve: readonly number[]): string => curve.map((c, i) => `${i ? 'L' : 'M'}${xOf(i / (curve.length - 1)).toFixed(1)} ${yOf(c).toFixed(1)}`).join('');

/** The score for each value of a setting. The limits go around the values, by 10 points: a small difference must not look like a big one. */
export function sweepShape(sweep: readonly SweepPoint[], at: number): { line: string; dots: { x: number; y: number; p: SweepPoint }[]; at: number | null; low: number; high: number } | null {
  if (sweep.length < 2) return null;
  const values = sweep.map(p => p.value), [from, to] = [Math.min(...values), Math.max(...values)];
  const low  = Math.max(0, Math.floor(Math.min(...sweep.map(p => p.right)) * 10 - .5) / 10), high = Math.min(1, Math.ceil(Math.max(...sweep.map(p => p.right)) * 10 + .5) / 10);
  const x = (v: number) => xOf((v - from) / (to - from)), dots = sweep.map(p => ({ x: x(p.value), y: yOf((p.right - low) / (high - low)), p }));
  return { line: dots.map((d, i) => `${i ? 'L' : 'M'}${d.x.toFixed(1)} ${d.y.toFixed(1)}`).join(''), dots, at: at >= from && at <= to ? x(at) : null, low, high };
}

export interface Pair { name: string; before: number; after: number }
/** The same stations on both sides. */
export function pairs(before: readonly TrialShare[], after: readonly TrialShare[], names: ReadonlyMap<string, string>): Pair[] {
  return after.flatMap(a => { const b = before.find(x => x.name === a.name); return b ? [{ name: names.get(a.name) ?? a.name, before: b.right, after: a.right }] : []; }).sort((a, b) => b.after - a.after);
}

/** How many blocks of tomorrow change their level. Null when the blocks do not have the same length. */
export function changedCells(before: ForecastDay | null, after: ForecastDay | null): number | null {
  if (!before || !after || before.blockHours !== after.blockHours) return null;
  return Object.entries(after.stations).reduce((n, [id, cells]) => n + cells.filter((c, i) => c.level !== before.stations[id]?.[i]?.level).length, 0);
}

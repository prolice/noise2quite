import { NightCell, NightDay, NightOverview, NightRun, NoiseShare } from '../../../core/models/night.models';
import { AGENT_RELEASES } from './agent-releases';
import { locale, tr } from '../../../core/i18n/i18n';

/** Lower bound of each step of colour, in dB. */
export const LDEN_STEPS = [0, 45, 50, 55, 60, 65];
export const PASS_STEPS = [0, 1, 25, 50, 100, 200];
export const stepOf = (value: number, steps: number[]): number => steps.filter(s => value >= s).length - 1;

/** Columns and rows chosen in the matrix: the cells where they cross. Null: all of them. */
export interface Choice { days: number[] | null; stations: string[] | null }

/** Everything from one to the other, whatever their order. */
export const between = <T>(all: readonly T[], a: T, b: T): T[] => {
  const [i, j] = [all.indexOf(a), all.indexOf(b)].sort((x, y) => x - y);
  return i < 0 ? [b] : all.slice(i, j + 1);
};

/** Adds these to a list, or takes them away when they are all in it. Null when nothing is left. */
export function toggled<T>(list: readonly T[] | null, these: readonly T[]): T[] | null {
  const now = list ?? [], left = these.every(x => now.includes(x)) ? now.filter(x => !these.includes(x)) : [...now, ...these.filter(x => !now.includes(x))];
  return left.length ? left : null;
}

/** What is asked of the server for these days: the list itself only when they do not all follow one another. */
export function periodOf(dates: readonly string[]): { from: string; to: string; days?: string[] } {
  const all = [...dates].sort(), from = all[0], to = all[all.length - 1];
  return (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1 === all.length ? { from, to } : { from, to, days: all };
}

export interface Dot { date: string; passes: number; lden: number }

/** One dot per day: passes heard and Lden, at one station or as the energy mean of all of them. */
export function dotsOf(o: NightOverview, station: string | null): Dot[] {
  const lines = o.stations.filter(s => !station || s.id === station);
  return o.days.flatMap((d, i) => {
    const cells = lines.map(s => s.days[i]).filter((c): c is NightCell => c?.lden_dB != null);
    // A day with fewer stations is not comparable with the others.
    if (!cells.length || cells.length < lines.length) return [];
    const mean = cells.reduce((sum, c) => sum + 10 ** (c.lden_dB! / 10), 0) / cells.length;
    return [{ date: d.date, passes: cells.reduce((sum, c) => sum + c.passes, 0), lden: 10 * Math.log10(mean) }];
  });
}

export interface MetarGap { from: string; to: string; kind: 'none' | 'part'; fromUtc: number; toUtc: number }
export interface MetarDay { expected: number; received: number; whole: number; gaps: MetarGap[]; slots: { state: string; from: string; to: string }[] }

/** The half hours of a day, with the time at the airport. */
export function metarOf(day: Pick<NightDay, 'fromUtc' | 'metar'>, timezone: string): MetarDay {
  const clock = new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', timeZone: timezone || 'UTC' });
  const utc = (i: number) => day.fromUtc + i * 1800, at = (i: number) => clock.format(utc(i) * 1000);
  const slots = [...day.metar].map((state, i) => ({ state, from: at(i), to: at(i + 1) }));
  const gaps = [...day.metar.matchAll(/0+|1+/g)].map(m => ({
    kind: m[0][0] === '0' ? 'none' as const : 'part' as const,
    from: at(m.index), to: at(m.index + m[0].length), fromUtc: utc(m.index), toUtc: utc(m.index + m[0].length),
  }));
  return { expected: slots.length, received: slots.filter(s => s.state !== '0').length, whole: slots.filter(s => s.state === '2').length, gaps, slots };
}

export type Source = 'tracks' | 'weather' | 'noise';
/** ok: nothing is missing. part: something is, for good. bad: something is, and a run may bring it. wait: the source has not published it yet. */
export type SourceState = 'ok' | 'part' | 'bad' | 'wait';
/** Of each state, never by the colour alone. */
export const SIGNS: Record<SourceState, string> = { ok: '✓', part: '~', bad: '⚠', wait: '⏳' };
/** Nothing to do here: adsb.lol has no archive of this day yet. */
export const waits = (d: Pick<NightDay, 'saved' | 'lack'>): boolean => !d.saved && d.lack?.kind === 'NotPublished';
/** Why the flights of a day are not all there. */
export const lackOf = (d: Pick<NightDay, 'lack'>): string => d.lack?.kind === 'NotPublished' ? tr('not published yet by adsb.lol') : d.lack?.kind === 'Failed' ? tr('reading failed on our side') : tr('not processed yet on our side');
export interface DayState {
  date: string; ok: boolean;
  says: { source: Source; name: string; state: SourceState; say: string }[];
  /** catch: compute what is missing. look: the same, for a day that was not published. read: read the archives of the day again. */
  fix: 'catch' | 'look' | 'read' | null;
}

/** What one day has and lacks, source by source. */
export function dayStateOf(d: NightDay, stations: number, metar: Pick<MetarDay, 'expected' | 'whole'>): DayState {
  const lack = metar.expected - metar.whole, late = waits(d);
  const tracks: SourceState = late ? 'wait' : !d.saved || d.missing && d.rebuilt == null ? 'bad' : d.missing ? 'part' : 'ok';
  const says: DayState['says'] = [
    { source: 'tracks', name: tr('Tracks'), state: tracks,
      say: !d.saved ? lackOf(d) : d.missing ? tracks === 'part' ? tr('{0} aircraft without a track, too few positions', d.missing) : tr('{0} aircraft without a track', d.missing) : tr('{0} flights', d.flights) },
    { source: 'weather', name: tr('Weather'), state: !lack ? 'ok' : late ? 'wait' : 'bad', say: lack && late ? tr('comes with the flights') : lack ? tr(lack > 1 ? '{0} half hours incomplete' : '{0} half hour incomplete', lack) : tr('{0} reports', metar.whole) },
    { source: 'noise', name: tr('Noise'), state: d.stations >= stations ? 'ok' : late ? 'wait' : 'bad', say: d.stations < stations && late ? tr('comes after the flights') : d.stations < stations ? tr('{0} of {1} stations not computed', stations - d.stations, stations) : tr('{0} stations', stations) },
  ];
  return { date: d.date, says, ok: says.every(s => s.state === 'ok'), fix: late ? 'look' : !d.saved || d.stations < stations ? 'catch' : tracks === 'bad' || lack ? 'read' : null };
}

/** A piece of ring, angles in turns from the top. */
export function sector(inner: number, outer: number, from: number, to: number, centre = 200): string {
  const at = (r: number, turn: number) => `${(centre + r * Math.sin(turn * 2 * Math.PI)).toFixed(2)} ${(centre - r * Math.cos(turn * 2 * Math.PI)).toFixed(2)}`;
  const big = to - from > 0.5 ? 1 : 0;
  return `M${at(inner, from)}L${at(outer, from)}A${outer} ${outer} 0 ${big} 1 ${at(outer, to)}L${at(inner, to)}A${inner} ${inner} 0 ${big} 0 ${at(inner, from)}Z`;
}

export interface Fit { r: number; slope: number; start: number }

/** Pearson correlation and least squares line. Null when there is too little to say something. */
export function fitOf(dots: Dot[]): Fit | null {
  const n = dots.length;
  if (n < 5) return null;
  const mx = dots.reduce((s, d) => s + d.passes, 0) / n, my = dots.reduce((s, d) => s + d.lden, 0) / n;
  let xx = 0, yy = 0, xy = 0;
  for (const d of dots) { xx += (d.passes - mx) ** 2; yy += (d.lden - my) ** 2; xy += (d.passes - mx) * (d.lden - my); }
  return xx && yy ? { r: xy / Math.sqrt(xx * yy), slope: xy / xx, start: my - (xy / xx) * mx } : null;
}

export const strength = (r: number): string => {
  const a = Math.abs(r);
  return a >= 0.8 ? tr('very strong') : a >= 0.6 ? tr('strong') : a >= 0.4 ? tr('moderate') : a >= 0.2 ? tr('weak') : tr('almost none');
};

export interface Bar { name: string; noise: number; traffic: number; flights: number; passes: number; lmax: number | null; /** Not one type or airline: the others together, or not known. */ group: boolean }

/** Share of the noise beside share of the flights, the loudest first, the small ones together. */
export function barsOf(shares: NoiseShare[], most: number): Bar[] {
  const energy = shares.reduce((s, x) => s + x.energy, 0) || 1, flights = shares.reduce((s, x) => s + x.flights, 0) || 1;
  const head = shares.length > most ? shares.slice(0, most - 1) : shares, rest = shares.slice(head.length);
  const all = rest.length
    ? [...head, rest.reduce((a, b) => ({ ...a, flights: a.flights + b.flights, passes: a.passes + b.passes, energy: a.energy + b.energy, lmax_dB: Math.max(a.lmax_dB ?? 0, b.lmax_dB ?? 0) || null }),
        { name: tr('{0} others', rest.length), rest: true, flights: 0, passes: 0, energy: 0, lmax_dB: null } as NoiseShare & { rest: boolean })]
    : head;
  return all.map(s => ({ name: s.name === '?' ? tr('Unknown') : fromLinks(s.name), group: s.name === '?' || 'rest' in s, noise: s.energy / energy, traffic: s.flights / flights, flights: s.flights, passes: s.passes, lmax: s.lmax_dB }));
}

/** Names that the agent gives itself (NoiseLinks); the others are those of types and airlines. */
const fromLinks = (name: string): string => ({ 'Private or other': tr('Private or other') }[name] ?? name);

/** 0 to 1. Steps appear while it runs: the flights first, then the noise. */
export const progressOf = (run: NightRun): number => run.planned ? run.steps.length / run.planned : run.endUtc ? 1 : 0;

export function lasting(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor(s / 60) % 60).padStart(2, '0')} min`;
}

export interface AgentState {
  /** Of its last run; null when that run was before the agent said it. */
  version: string | null; commit: string | null;
  /** A newer version is written, but this one still runs. */
  late: boolean;
  /** First of the known runs with this version. */
  sinceUtc: string | null;
  runs: number; good: number; asked: number;
  /** Mean time of the work done, in seconds. */
  steps: { kind: 'Flights' | 'Noise' | 'Links'; count: number; seconds: number }[];
}

/** @param items The latest first. */
export function agentOf(items: readonly { run: NightRun; cut: boolean }[], newest = AGENT_RELEASES[0].version): AgentState {
  const [version, commit] = (items[0]?.run.agent ?? '').split('+'), ended = items.filter(i => i.cut || i.run.state !== 'Running');
  const others = items.findIndex(i => i.run.agent !== items[0].run.agent), same = others < 0 ? items : items.slice(0, others);
  return {
    version: version || null, commit: commit?.slice(0, 7) || null, late: !!version && version !== newest, sinceUtc: version ? same[same.length - 1].run.startUtc : null,
    runs: ended.length, good: ended.filter(i => !i.cut && i.run.state === 'Done').length, asked: ended.filter(i => i.run.request).length,
    steps: (['Flights', 'Noise', 'Links'] as const).map(kind => {
      const done = items.flatMap(i => i.run.steps).filter(s => s.kind === kind && s.state === 'Done');
      return { kind, count: done.length, seconds: done.length ? done.reduce((sum, s) => sum + s.seconds, 0) / done.length : 0 };
    }),
  };
}

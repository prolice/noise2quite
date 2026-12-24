import { NightCell, NightOverview, NightRun, NoiseShare } from '../../../core/models/night.models';

/** Lower bound of each step of colour, in dB. */
export const LDEN_STEPS = [0, 45, 50, 55, 60, 65];
export const PASS_STEPS = [0, 1, 25, 50, 100, 200];
export const stepOf = (value: number, steps: number[]): number => steps.filter(s => value >= s).length - 1;

/** Days and stations that a click has chosen; station null: all of them. */
export interface Choice { from: number; to: number; station: string | null }

/** From the first cell clicked to this one, when both are of the same line. */
export const extend = (choice: Choice | null, day: number, station: string | null): Choice =>
  choice && choice.station === station ? { station, from: Math.min(choice.from, day), to: Math.max(choice.to, day) } : { station, from: day, to: day };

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
  return a >= 0.8 ? 'very strong' : a >= 0.6 ? 'strong' : a >= 0.4 ? 'moderate' : a >= 0.2 ? 'weak' : 'almost none';
};

export interface Bar { name: string; noise: number; traffic: number; flights: number; passes: number; lmax: number | null }

/** Share of the noise beside share of the flights, the loudest first, the small ones together. */
export function barsOf(shares: NoiseShare[], most: number): Bar[] {
  const energy = shares.reduce((s, x) => s + x.energy, 0) || 1, flights = shares.reduce((s, x) => s + x.flights, 0) || 1;
  const head = shares.length > most ? shares.slice(0, most - 1) : shares, rest = shares.slice(head.length);
  const all = rest.length
    ? [...head, rest.reduce((a, b) => ({ name: a.name, flights: a.flights + b.flights, passes: a.passes + b.passes, energy: a.energy + b.energy, lmax_dB: Math.max(a.lmax_dB ?? 0, b.lmax_dB ?? 0) || null }),
        { name: `${rest.length} others`, flights: 0, passes: 0, energy: 0, lmax_dB: null } as NoiseShare)]
    : head;
  return all.map(s => ({ name: s.name === '?' ? 'Unknown' : s.name, noise: s.energy / energy, traffic: s.flights / flights, flights: s.flights, passes: s.passes, lmax: s.lmax_dB }));
}

/** 0 to 1. Steps appear while it runs: the flights first, then the noise. */
export const progressOf = (run: NightRun): number => run.planned ? run.steps.length / run.planned : run.endUtc ? 1 : 0;

export function lasting(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor(s / 60) % 60).padStart(2, '0')} min`;
}

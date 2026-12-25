/**
 * The figures behind the drawings of the documentation: the same table as the server for one aircraft, without the weather,
 * the ground nor the direction. Good to understand, not to know the level at a place.
 */
export type Flight = 'departure' | 'arrival';

/** LAmax of the Boeing 737-800, Directive (EU) 2015/996, appendix I (Acoustics/Anp/anp_lamax.csv, CF567B): thrust 19,000 and 4,000 lb. © European Union. */
const FEET = [200, 400, 630, 1000, 2000, 4000, 6300, 10000, 16000, 25000];
const LAMAX: Record<Flight, number[]> = {
  departure: [102.7, 96, 91.7, 87.1, 79.7, 71.7, 66.1, 59.5, 52.2, 44.9],
  arrival:   [93.6, 86.5, 81.7, 76.6, 68.7, 59.9, 53.4, 46.6, 37.8, 29.7],
};
const LOGS = FEET.map(f => Math.log10(f * .3048));

/** Level at a distance: a straight line between two columns, over the logarithm of the distance, as the directive asks. */
export function levelAt(distanceM: number, flight: Flight): number {
  const table = LAMAX[flight], x = Math.log10(Math.max(distanceM, 30));
  let i = 1;
  while (i < LOGS.length - 1 && x > LOGS[i]) i++;
  return table[i - 1] + (table[i] - table[i - 1]) * (x - LOGS[i - 1]) / (LOGS[i] - LOGS[i - 1]);
}

export const SOUND_MS = 343;

/** The same source several times at once. */
export const together = (level: number, count: number): number => level + 10 * Math.log10(count);

/** Lden of a day where every pass brings the same sound energy (SEL): the evening counts 5 dB more, the night 10. */
export function ldenOf(passes: { day: number; evening: number; night: number }, sel: number): number | null {
  const weighed = passes.day + passes.evening * 10 ** .5 + passes.night * 10;
  return weighed > 0 ? sel + 10 * Math.log10(weighed / 86_400) : null;
}

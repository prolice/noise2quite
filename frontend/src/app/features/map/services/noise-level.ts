export type NoiseCategory = 'quiet' | 'moderate' | 'loud' | 'intense';

/** Colour of a level, wherever it is drawn. */
export const NOISE_COLOURS: Record<NoiseCategory, string> = {
  quiet: '#15803d', moderate: '#a16207', loud: '#c2410c', intense: '#dc2626',
};

/** The one place that says how loud a level in dB(A) is. */
export function noiseCategory(lp: number): NoiseCategory {
  return lp < 45 ? 'quiet' : lp < 60 ? 'moderate' : lp < 75 ? 'loud' : 'intense';
}

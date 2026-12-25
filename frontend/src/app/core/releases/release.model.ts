export interface Change { kind: 'new' | 'better' | 'fixed'; text: string }
/** @property version Followed by its stage: alpha, then beta, then nothing. */
export interface Release { version: string; date: string; title: string; changes: Change[] }

/** "0.7.0-alpha" → "alpha". */
export const stageOf = (version: string): string => version.split('+')[0].split('-')[1] ?? '';

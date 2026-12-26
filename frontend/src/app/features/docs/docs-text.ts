import { Chapter } from '../../core/help/help-topics';
import { Language, language } from '../../core/i18n/i18n';
import { RefGroup, RefId } from './references';

/** [name, explanation] */
export type Entry = readonly [string, string];
export interface ChapterText { title: string; lead: string; points: readonly Entry[]; note?: string }

/** The documentation in one language, in a file of its own: the map never loads it. The compiler sees a missing text. */
export interface DocsText {
  title: string; lead: string; lead2: string; fly: string; pause: string; play: string;
  back: string; contents: string; search: string; nothing: string; example: string;
  chapters: Record<Chapter, ChapterText>;
  /** Drawings and what one can try. */
  replay: string; tracks: string; method: string; guide: string;
  scale: readonly [string, string, string, string];
  sum: { count: string; result: string; one: string; more: string };
  lab: { height: string; side: string; departure: string; arrival: string; distance: string; delay: string; heard: string; outside: string; angle: string; far: string; drawing: string };
  day: { day: string; evening: string; night: string; result: string; none: string; say: string; dial: string; example: string };
  gap: { title: string; departures: string; arrivals: string; low: string; high: string };
  /** The references: what each one says for this site. Their titles are in references.ts. */
  symbolsTitle: string; refGroups: Record<RefGroup, string>; refs: Record<RefId, string>;
}

const FILES: Record<Language, () => Promise<DocsText>> = {
  en: () => import('./text-en').then(m => m.DOCS_EN),
  fr: () => import('./text-fr').then(m => m.DOCS_FR),
  nl: () => import('./text-nl').then(m => m.DOCS_NL),
  de: () => import('./text-de').then(m => m.DOCS_DE),
};
export const loadDocs = (): Promise<DocsText> => FILES[language()]();

const plain = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
export interface Found { chapter: Chapter; title: string; text: string }

/** Every word must be there, whatever the accents and the capitals. A name that matches comes first. */
export function searchDocs(docs: DocsText, asked: string): Found[] {
  const words = plain(asked).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const all = (Object.entries(docs.chapters) as [Chapter, ChapterText][]).flatMap(([chapter, c]) =>
    [{ chapter, title: c.title, text: c.lead }, ...c.points.map(([title, text]) => ({ chapter, title, text }))]);
  const inTitle = (f: Found) => words.every(w => plain(f.title).includes(w));
  return all.filter(f => words.every(w => plain(`${f.title} ${f.text}`).includes(w))).sort((a, b) => +inTitle(b) - +inTitle(a)).slice(0, 7);
}

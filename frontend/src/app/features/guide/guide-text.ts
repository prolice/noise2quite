import { Language, language } from '../../core/i18n/i18n';
import { DocsText } from '../docs/docs-text';

/** The pages of the guide, in their order. */
export const PAGES = ['journey', 'track', 'sound', 'weather', 'indicators'] as const;
export type PageId = typeof PAGES[number];
export type LabId = 'pipe' | 'track' | 'distance' | 'wind' | 'pressure' | 'pass' | 'leq' | 'day' | 'annoy' | 'zones';
/** The drawing shown after a part of a page, by the place of that part. */
export const LABS: Record<PageId, Record<number, LabId>> = {
  journey: { 0: 'pipe' }, track: { 0: 'track' }, sound: { 0: 'distance' }, weather: { 0: 'wind', 3: 'pressure' },
  indicators: { 0: 'pass', 1: 'leq', 2: 'day', 4: 'annoy', 5: 'zones' },
};

/** [title, text] */
export type Part = readonly [string, string];
export interface PageText { title: string; lead: string; card: string; parts: readonly Part[]; note: string }

/** The welcome page and the guide in one language, in a file of its own: the map never loads it. The compiler sees a missing text. */
export interface GuideText {
  home: {
    title: string; lead: string; choose: string; how: string; signIn: string; account: string; pause: string; play: string; fly: string;
    facts: readonly [string, string, string, string];
    airportsTitle: string; airportsLead: string; open: string; replay: string; tracks: string; lastDay: string; stations: string; runway: string; mapOf: string;
    soon: string; soonText: string;
    waysTitle: string; ways: readonly [Part, Part, Part];
    guidesTitle: string; guidesLead: string; docs: string; docsText: string;
    limitsTitle: string; limits: readonly [Part, Part, Part]; foot: string; references: string;
  };
  common: { home: string; map: string; guide: string; pages: string; previous: string; next: string; docs: string; example: string; read: string };
  pages: Record<PageId, PageText>;
  pipe: readonly [Part, Part, Part, Part, Part];
  track: { every: string; first: string; dots: string; lines: string; curve: string; real: string; received: string; gap: string; said: string; drawing: string; show: string };
  distance: { height: string; departure: string; arrival: string; delay: string; less: string; drawing: string; axis: string };
  wind: { from: string; speed: string; runway: string; head: string; calm: string; departures: string; arrivals: string; east: string; west: string; drawing: string; said: string };
  pressure: { qnh: string; says: string; real: string; said: string; higher: string; same: string };
  pass: { height: string; max: string; sel: string; above: string; drawing: string; seconds: string; time: string };
  leq: { count: string; result: string; none: string; said: string };
  day: DocsText['day'];
  annoy: { lden: string; lnight: string; aircraft: string; road: string; annoyed: string; sleep: string; who: string; above: string; under: string; drawing: string; people: string; source: string };
  zones: { title: string; none: string; rows: readonly [Part, Part, Part, Part]; source: string };
}

const FILES: Record<Language, () => Promise<GuideText>> = {
  en: () => import('./text-en').then(m => m.GUIDE_EN),
  fr: () => import('./text-fr').then(m => m.GUIDE_FR),
  nl: () => import('./text-nl').then(m => m.GUIDE_NL),
  de: () => import('./text-de').then(m => m.GUIDE_DE),
};
export const loadGuide = (): Promise<GuideText> => FILES[language()]();
